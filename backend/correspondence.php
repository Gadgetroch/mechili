<?php
/**
 * Correspondence matches: two to four seats, for players who are never online at the same time. The
 * server keeps the moves of every seat, hides a round's moves from the other side until all seats have
 * finished it, and never runs the simulation.
 *
 * AI seats: the browser of one human (an ally if there is one, see runnerOf) plays them and sends their
 * moves. A player who gives up is replaced by the AI while a human is left on their side; one who has not
 * played for a week can be counted as giving up by those who wait.
 *
 * Who is who: every browser holds a random secret (`key`, 32 bytes, src/game/playerKey.ts) and sends
 * it with each request; only its SHA-256 is stored. A seat belongs to the first player who enters it.
 * So a name proves nothing, an invitation works once, and a copied match address opens nothing. A
 * second device joins the same player with a one-time code (linkCode / linkDevice).
 *
 * Storage, below players/ (denied to browsers, left alone by the deploy):
 *   correspondence/matches/{id}.json    correspondence/of/{player}.json     match ids of a player
 *   correspondence/alerts/{player}.json browsers to notify, with their texts
 *   correspondence/devices/{hash}.json  the player a linked device belongs to
 *   correspondence/waiting.json         matches without a second player yet
 *   correspondence/steam/               Steam notifications, see steam.php
 *   correspondence/codes.json           codes still valid        correspondence/quota.json   today's use per address
 *
 * POST ?action=… with a JSON body that always holds `key`; answers { ok, … } or { ok: false, error }.
 *   create     { version, contentHash, build, seed, settings, config?, seats, seat, rematch?, blindStart? } → { id, token, invites }
 *              blindStart: this build plays round 1 without the other side's commanders, they stay hidden until it is over
 *              seats: 2 or 4 of { side, kind: me | friend | anyone | ai, name?, loadout?, army?, … }
 *   find       { version, contentHash, seat, build?, id? } → { id, token } a seat for anyone: in that match, else in
 *              the oldest plain one, or error `none`; with `build`, only started with exactly that build
 *   open       { version, contentHash, build? } → { matches } those with a seat for anyone
 *   join       { id, token, seat }            enters a seat, or refreshes its name and picture
 *   fill       { id, token, bots }            the maker gives the free seats to the AI
 *   sync       { id, token, sent, have, rev, rosterRev, heard, chat, full? } → the news of every seat
 *   goOn       { id, token }                  counts the players awaited for a week as having given up
 *   reopen     { id, token }                  takes back the end of a turn the opponent has not answered
 *   list       → { matches }                  linkCode → { code }       linkDevice { code }
 *   pushKey    → { key }                      alertOn { endpoint, keys, texts }     alertOff { endpoint }
 *   steamLink  { ticket, appid } → { on }     proves the Steam account behind this player (off without a key)
 *   steamOpen  { sessionid } → { id, token }  the match behind a Steam notification, for its players
 *
 * Needs PHP 8.1 with mbstring, and for the notifications openssl and allow_url_fopen.
 *
 * Environment: CORRESPONDENCE_DIR moves the storage; STEAM_KEY_FILE turns Steam notifications on.
 */

require __DIR__ . '/push.php';
require __DIR__ . '/steam.php';

const MAX_BODY = 300000;
const MAX_FILE = 2000000;
// settings, or the loadout of a seat, as text
const MAX_PART = 20000;
// one move, and all those of a seat (a move takes about 150 bytes)
const MAX_MESSAGE = 8000;
const MAX_LOG = 250000;
const MAX_MATCHES = 5000;
const MAX_RUNNING = 20;
const MAX_LISTED = 60;
const DAY = 24 * 3600;
const KEEP_SECONDS = 90 * DAY;
// a match nobody entered
const WAIT_SECONDS = 14 * DAY;
// a player, linked device or notified browser that has not come back
const AWAY_SECONDS = 180 * DAY;
// how long the others wait for a turn before they may go on without its player
const LATE_SECONDS = 7 * DAY;
const CODE_SECONDS = 600;
const CREATE_COOLDOWN = 5;
// per internet address
const PER_DAY = ['match' => 40, 'link' => 20, 'steam' => 60];
// matches started against one player who has not played in them yet
const MAX_UNANSWERED = 3;
// browsers of one player that are notified
const MAX_ALERTED = 5;
// the most the game shows, and the length it allows
const CHAT_LINES = 100;
const CHAT_TEXT = 120;
// what the lobby sets on a seat, handed on as it is
const SEAT_CHIPS = ['army', 'yearRole', 'aiDifficulty', 'aiPersonality'];
const KINDS = ['action', 'undo', 'battleEnd', 'quit', 'over'];
const JSON_STYLE = JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION;

function store(string $below = ''): string {
    return (getenv('CORRESPONDENCE_DIR') ?: __DIR__ . '/players/correspondence') . $below;
}

function prepareStore(): void {
    foreach (['', '/matches', '/of', '/devices', '/alerts'] as $below) if (!is_dir(store($below))) @mkdir(store($below), 0750, true);
    $deny = store('/.htaccess');
    if (!is_file($deny)) @file_put_contents($deny, "Require all denied\n");
}

function reply(array $data): never {
    echo json_encode($data, JSON_STYLE);
    exit;
}

/** Answers right away, then carries on: a player never waits for the notification services. */
function replyThen(array $data, callable $after): never {
    $text = json_encode($data, JSON_STYLE);
    ignore_user_abort(true);
    header('Content-Length: ' . strlen($text));
    echo $text;
    while (ob_get_level() > 0) ob_end_flush();
    flush();
    if (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
    $after();
    exit;
}

function refuse(string $error): never {
    reply(['ok' => false, 'error' => $error]);
}

// --- files -------------------------------------------------------------------

/** Waits for a write in progress to end; null if the file does not exist. */
function readShared(string $path): mixed {
    $handle = @fopen($path, 'r');
    if (!$handle) return null;
    flock($handle, LOCK_SH);
    $text = stream_get_contents($handle);
    fclose($handle);
    return json_decode((string) $text);
}

/** The file is already locked; false if the disk did not take everything: what was there is put back. */
function overwrite($handle, string $text): bool {
    rewind($handle);
    $before = stream_get_contents($handle);
    foreach ([$text, $before] as $i => $content) {
        rewind($handle);
        if (fwrite($handle, $content) === strlen($content) && ftruncate($handle, strlen($content)) && fflush($handle)) return $i === 0;
    }
    return false;
}

/** Changes a small list file under its lock; `$change` gets the list by reference and its result is returned. */
function changeList(string $path, callable $change): mixed {
    $handle = @fopen($path, 'c+');
    if (!$handle || !flock($handle, LOCK_EX)) refuse('storage');
    $list = json_decode((string) stream_get_contents($handle), true) ?: [];
    $result = $change($list);
    if (!overwrite($handle, json_encode($list, JSON_STYLE))) refuse('storage');
    fclose($handle);
    return $result;
}

function matchFile(mixed $id): string {
    if (!is_string($id) || preg_match('/^[a-f0-9]{16}$/D', $id) !== 1) refuse('unknown');
    return store("/matches/$id.json");
}

/** The match, its file locked until closed or the end of the request. */
function openMatch(mixed $id): array {
    $handle = @fopen(matchFile($id), 'r+');
    if (!$handle) refuse('unknown');
    flock($handle, LOCK_EX);
    return [$handle, json_decode(stream_get_contents($handle)) ?? refuse('storage')];
}

function saveMatch($handle, object $match): void {
    $match->updated = time();
    $text = json_encode($match, JSON_STYLE);
    if ($text === false || strlen($text) > MAX_FILE) refuse('too-big');
    if (!overwrite($handle, $text)) refuse('storage');
}

// --- players -----------------------------------------------------------------

/** This device's own identity: never the secret itself. */
function deviceOf(object $body): string {
    $key = $body->key ?? null;
    if (!is_string($key) || preg_match('/^[a-f0-9]{64}$/D', $key) !== 1) refuse('bad-key');
    return hash('sha256', $key);
}

/** The player behind a device: itself, unless it was linked to another one. */
function playerOf(object $body): string {
    $device = deviceOf($body);
    keepFresh("/devices/$device.json");
    return readShared(store("/devices/$device.json"))->player ?? $device;
}

function matchesOf(string $player): array {
    return readShared(store("/of/$player.json")) ?? [];
}

function noteMatch(string $player, string $id): void {
    changeList(store("/of/$player.json"), static function (array &$ids) use ($id): void {
        $ids = array_values(array_unique([$id, ...$ids]));
    });
}

/** May this player start or enter one more match? Makes room in their list too: only matches that ended leave it. No lock may be held. */
function hasRoom(string $player): bool {
    $ids = matchesOf($player);
    $ended = array_values(array_filter($ids, static fn($id) => !($match = readShared(matchFile($id))) || ($seat = array_search($player, $match->owners, true)) === false || isOver($match, $seat)));
    $surplus = count($ids) - MAX_LISTED + 1;
    if ($surplus > 0 && $ended) {
        $leaving = array_slice($ended, -$surplus);
        changeList(store("/of/$player.json"), static function (array &$known) use ($leaving): void {
            $known = array_values(array_diff($known, $leaving));
        });
    }
    return count($ids) - count($ended) < MAX_RUNNING;
}

/** Marks a file as still in use, once a day. */
function keepFresh(string $below): void {
    $at = @filemtime(store($below));
    if ($at !== false && $at < time() - DAY) @touch(store($below));
}

/** Counts one use of today for this internet address; an IPv6 home is its /64. */
function spend(string $what): void {
    $address = @inet_pton($_SERVER['REMOTE_ADDR'] ?? '') ?: '?';
    $from = hash('sha256', strlen($address) === 16 ? substr($address, 0, 8) : $address);
    $error = changeList(store('/quota.json'), static function (array &$quota) use ($what, $from): ?string {
        $today = gmdate('Y-m-d');
        if (($quota['day'] ?? '') !== $today) $quota = ['day' => $today, 'used' => []];
        $used = $quota['used'][$from] ?? [];
        if ($what === 'match' && time() - ($used['at'] ?? 0) < CREATE_COOLDOWN) return 'wait';
        if (($used[$what] ?? 0) >= PER_DAY[$what]) return 'full';
        $quota['used'][$from] = [$what => ($used[$what] ?? 0) + 1] + ($what === 'match' ? ['at' => time()] : []) + $used;
        return null;
    });
    if ($error !== null) refuse($error);
}

/** Once a day: what nobody uses any more goes. */
function tidy(): void {
    $done = store('/tidied');
    if (@filemtime($done) > time() - DAY) return;
    @touch($done);
    foreach (['matches' => KEEP_SECONDS, 'of' => AWAY_SECONDS, 'devices' => AWAY_SECONDS, 'alerts' => AWAY_SECONDS, 'steam/links' => AWAY_SECONDS] as $folder => $kept) {
        foreach (glob(store("/$folder/*.json")) ?: [] as $file) if (@filemtime($file) < time() - $kept) @unlink($file);
    }
    changeList(store('/waiting.json'), static function (array &$waiting): void {
        $waiting = array_values(array_filter($waiting, static function (array $one): bool {
            if ($one['at'] > time() - WAIT_SECONDS) return true;
            $handle = @fopen(matchFile($one['id']), 'r+');
            $match = $handle && flock($handle, LOCK_EX) ? json_decode(stream_get_contents($handle)) : null;
            if ($match && count(array_filter($match->owners)) < 2 && freeSeats($match)) @unlink(matchFile($one['id']));
            return false;
        }));
    });
    if (steamOn()) steamTidy();
}

/** A code to read on one device and type on the other: 60 random bits, ten minutes, once. */
function linkCode(string $player): never {
    spend('link');
    $letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    $code = '';
    for ($i = 0; $i < 12; $i++) $code .= $letters[random_int(0, 31)];
    changeList(store('/codes.json'), static function (array &$codes) use ($player, $code): void {
        $codes = array_filter($codes, static fn($one) => $one['at'] > time() - CODE_SECONDS && $one['player'] !== $player);
        $codes[hash('sha256', $code)] = ['player' => $player, 'at' => time()];
    });
    reply(['ok' => true, 'code' => implode('-', str_split($code, 4))]);
}

/** This device becomes one more device of the code's player, and brings its own matches along. */
function linkDevice(object $body, string $before): never {
    $code = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', is_string($body->code ?? null) ? $body->code : '') ?? '');
    // taken out under the lock: two requests at once cannot both use it
    $player = changeList(store('/codes.json'), static function (array &$codes) use ($code): ?string {
        $found = $codes[hash('sha256', $code)] ?? null;
        unset($codes[hash('sha256', $code)]);
        return $found && $found['at'] > time() - CODE_SECONDS ? $found['player'] : null;
    });
    if ($player === null) refuse('bad-code');
    if ($player === $before) reply(['ok' => true]);
    foreach (matchesOf($before) as $id) {
        $handle = @fopen(matchFile($id), 'r+');
        if (!$handle) continue;
        flock($handle, LOCK_EX);
        $match = json_decode(stream_get_contents($handle));
        // both seats of one match can never belong to one player
        if (!in_array($player, $match->owners, true)) {
            $match->owners = array_map(static fn($owner) => $owner === $before ? $player : $owner, $match->owners);
            if (!overwrite($handle, json_encode($match, JSON_STYLE))) refuse('storage');
            noteMatch($player, $id);
        }
        fclose($handle);
    }
    if (@file_put_contents(store('/devices/' . deviceOf($body) . '.json'), json_encode(['player' => $player]), LOCK_EX) === false) refuse('storage');
    // its notifications come along too
    foreach (alertedOf($before) as $one) setAlerted($player, $one);
    @unlink(store("/alerts/$before.json"));
    steamMoveLink($before, $player);
    replyThen(['ok' => true], static function () use ($player): void {
        foreach (matchesOf($player) as $id) steamSync($id);
    });
}

/** The seat a token names, whoever asks. */
function seatNamed(object $match, mixed $token): int {
    foreach ($match->tokens as $seat => $known) if (is_string($token) && $known !== null && hash_equals($known, $token)) return $seat;
    refuse('unknown');
}

/** The seat a token names, for its owner only. */
function seatOf(object $match, mixed $token, string $player): int {
    $seat = seatNamed($match, $token);
    if ($match->owners[$seat] !== $player) refuse('not-yours');
    return $seat;
}

// --- "It's your turn" ----------------------------------------------------------

function serverKey(): OpenSSLAsymmetricKey {
    return pushKey(store('/push-key.pem'));
}

/** The browsers of a player to notify. */
function alertedOf(string $player): array {
    return readShared(store("/alerts/$player.json")) ?? [];
}

/** Adds a browser, replaces the one with the same address, or (null texts) forgets it. */
function setAlerted(string $player, object $device): void {
    changeList(store("/alerts/$player.json"), static function (array &$known) use ($device): void {
        $others = array_values(array_filter($known, static fn($one) => $one['endpoint'] !== $device->endpoint));
        $known = isset($device->texts) ? array_slice([...$others, $device], -MAX_ALERTED) : $others;
    });
}

/** The sentences this browser shows, in its player's language: {{name}} and {{round}} are filled in here. */
function cleanTexts(mixed $texts): object {
    $clean = (object) [];
    foreach (['title', 'commander', 'round'] as $name) {
        $text = $texts->$name ?? null;
        if (!is_string($text) || trim($text) === '') refuse('bad-request');
        $clean->$name = mb_strcut(trim($text), 0, 200);
    }
    return $clean;
}

function alertOn(object $body, string $player): never {
    $device = cleanDevice($body) ?? refuse('bad-request');
    $device->texts = cleanTexts($body->texts ?? null);
    // before a first match, a new player costs nothing to invent
    if (!matchesOf($player) && !alertedOf($player)) spend('link');
    setAlerted($player, $device);
    reply(['ok' => true]);
}

function alertOff(object $body, string $player): never {
    if (is_string($body->endpoint ?? null)) setAlerted($player, (object) ['endpoint' => $body->endpoint]);
    reply(['ok' => true]);
}

/** The seats whose player has to do something now. */
function awaitedSeats(object $match): array {
    return array_values(array_filter(array_keys($match->roster), static fn($seat) => isPlayed($match, $seat) && !isOver($match, $seat) && isTurnOf($match, $seat)));
}

/** Tells the players whose turn has just come: their browsers, then Steam. */
function alertNew(string $id, object $match, array $before): void {
    $new = array_values(array_diff(awaitedSeats($match), $before));
    foreach ($new as $seat) alertSeat($id, $match, $seat);
    try {
        steamSync($id, $new);
        steamRetry();
    } catch (Throwable $error) {
        // not its message or trace: nothing near the key goes into a log
        error_log('steam: ' . get_class($error));
    }
}

/** The match file is released by now: a slow notification service blocks nobody, a browser that is gone is forgotten. */
function alertSeat(string $id, object $match, int $seat): void {
    $player = $match->owners[$seat];
    $devices = alertedOf($player);
    if (!$devices) return;
    ['round' => $round, 'opponent' => $opponent] = summary($match, $seat);
    $content = static fn(object $device): array => [
        'match' => $id,
        'title' => $device->texts->title,
        'body' => strtr($round < 1 ? $device->texts->commander : $device->texts->round, ['{{name}}' => $opponent ?? '…', '{{round}}' => (string) $round]),
        'link' => "./?async=$id.{$match->tokens[$seat]}",
    ];
    try {
        foreach (sendToAll($devices, $content, $id, serverKey()) as $endpoint) setAlerted($player, (object) ['endpoint' => $endpoint]);
    } catch (Throwable $error) {
        error_log('notification: ' . $error->getMessage());
    }
}

// --- match state -------------------------------------------------------------

/** Last round finished by a seat; -1: commander not chosen yet. */
function endedRound(array $log): int {
    return array_reduce($log, static fn(int $ended, object $message): int => max($ended, endOf($message)), -1);
}

/** The round this message finishes, -1 if none. */
function endOf(object $message): int {
    $kind = $message->type === 'action' ? $message->action->kind ?? '' : '';
    return $kind === 'endDeployment' || ($kind === 'chooseCard' && $message->round === 0) ? $message->round : -1;
}

/** A human is on this seat, and has not given up. */
function isPlayed(object $match, int $seat): bool {
    return $match->owners[$seat] !== null && $match->roster[$seat]->controller === 'human' && !hasSaid($match, $seat, 'quit');
}

function hasSaid(object $match, int $seat, string $type): bool {
    foreach ($match->log[$seat] as $message) if ($message->type === $type) return true;
    return false;
}

/** The side whose last human has given up, with nobody left to come; or null. */
function lostSide(object $match): ?string {
    foreach (array_keys($match->roster) as $seat) {
        if (!hasSaid($match, $seat, 'quit')) continue;
        $side = $match->roster[$seat]->side;
        $left = array_filter(array_keys($match->roster), static fn($other) => $match->roster[$other]->side === $side && (isPlayed($match, $other) || isFree($match, $other)));
        if (!$left) return $side;
    }
    return null;
}

/** Over for this seat: its player saw the end or gave up, or a side is lost. */
function isOver(object $match, int $seat): bool {
    return hasSaid($match, $seat, 'over') || hasSaid($match, $seat, 'quit') || lostSide($match) !== null;
}

/** The seat whose browser plays this AI seat: an ally if there is one, who has every reason to let it play well. */
function runnerOf(object $match, int $ai): ?int {
    $humans = array_filter(array_keys($match->roster), static fn($seat) => isPlayed($match, $seat));
    $allies = array_filter($humans, static fn($seat) => $match->roster[$seat]->side === $match->roster[$ai]->side);
    return array_values($allies ?: $humans)[0] ?? null;
}

/** The player who decides about the free seats: the one who made the match, else the first one left. */
function keeperOf(object $match): ?int {
    if (isPlayed($match, $match->maker)) return $match->maker;
    foreach (array_keys($match->roster) as $seat) if (isPlayed($match, $seat)) return $seat;
    return null;
}

function isAi(object $match, int $seat): bool {
    return $match->roster[$seat]->controller === 'ai';
}

/** The seats this player sends the moves of. */
function writtenBy(object $match, int $seat): array {
    return [$seat, ...array_values(array_filter(array_keys($match->roster), static fn($other) => isAi($match, $other) && runnerOf($match, $other) === $seat))];
}

/** The last round every seat has finished. */
function openRound(object $match): int {
    return min(array_map(endedRound(...), $match->log));
}

/** Round 1 is played right after choosing a commander, without waiting for the others' choice. */
function playableAfter(int $open): int {
    return max($open, 0);
}

function isTurnOf(object $match, int $seat): bool {
    $open = playableAfter(openRound($match));
    foreach (writtenBy($match, $seat) as $own) if (endedRound($match->log[$own]) <= $open) return true;
    return false;
}

/** The moves of a seat that another one is allowed to see: a team shares its plans. */
function visibleLog(object $match, int $seat, int $viewer): array {
    if ($match->roster[$seat]->side === $match->roster[$viewer]->side || in_array($seat, writtenBy($match, $viewer), true)) return $match->log[$seat];
    $open = openRound($match);
    // both sides place round 1 without knowing the other commander, whoever came first
    if ($open < 1 && ($match->blindStart ?? false)) return [];
    // the start of the log, without gaps: the next answer carries on from there
    foreach ($match->log[$seat] as $i => $message) if ($message->round > $open) return array_slice($match->log[$seat], 0, $i);
    return $match->log[$seat];
}

function isFree(object $match, int $seat): bool {
    return $match->owners[$seat] === null && !isAi($match, $seat);
}

function freeSeats(object $match): array {
    return array_values(array_filter(array_keys($match->roster), static fn($seat) => isFree($match, $seat)));
}

/** A player everybody has been waiting for since a week. */
function isLate(object $match, int $seat): bool {
    return isPlayed($match, $seat) && endedRound($match->log[$seat]) <= openRound($match) && !freeSeats($match) && time() - $match->roundAt > LATE_SECONDS;
}

function summary(object $match, int $seat): array {
    $open = openRound($match);
    $seats = array_map(static fn($at) => [
        'name' => isFree($match, $at) ? null : $match->roster[$at]->name,
        'side' => $match->roster[$at]->side,
        'ai' => isAi($match, $at),
        // an AI from the start, not the stand-in of a player who gave up
        'bot' => isAi($match, $at) && $match->owners[$at] === null,
        'open' => in_array($at, $match->open, true),
        'waited' => !isAi($match, $at) && endedRound($match->log[$at]) <= $open,
        'late' => isLate($match, $at),
    ], array_keys($match->roster));
    $rivals = array_filter($seats, static fn($one) => $one['side'] !== $match->roster[$seat]->side && $one['name'] !== null);
    return [
        'seat' => $seat,
        'seats' => $seats,
        'joined' => freeSeats($match) === [],
        'opponent' => $rivals ? implode(' & ', array_column($rivals, 'name')) : null,
        'round' => max($open, min(0, endedRound($match->log[$seat]))) + 1,
        'myTurn' => isTurnOf($match, $seat),
        'over' => isOver($match, $seat),
        'lost' => lostSide($match),
        'updated' => $match->updated,
        'version' => $match->version,
    ];
}

/** Data of the game, kept as it is; its size is all the server knows about it. */
function smallPart(mixed $part): mixed {
    if (strlen((string) json_encode($part, JSON_STYLE)) > MAX_PART) refuse('too-big');
    return $part;
}

function cleanSeat(mixed $entry, string $side): object {
    if (!is_object($entry) || !is_string($entry->name ?? null) || trim($entry->name) === '') refuse('bad-seat');
    $clean = (object) ['side' => $side, 'controller' => 'human', 'name' => mb_strcut(trim(strip_tags($entry->name)), 0, 40)];
    foreach (SEAT_CHIPS as $chip) if (is_string($entry->$chip ?? null) && preg_match('/^[a-zA-Z0-9-]{1,30}$/D', $entry->$chip) === 1) $clean->$chip = $entry->$chip;
    if (isset($entry->loadout)) $clean->loadout = smallPart($entry->loadout);
    $avatar = $entry->avatar ?? null;
    if (is_string($avatar) && strlen($avatar) < 200000 && preg_match('#^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$#D', $avatar) === 1) $clean->avatar = $avatar;
    return $clean;
}

// --- starting and entering ---------------------------------------------------

/** Matches between these two that the second one has not played in yet. */
function countUnanswered(string $player, string $rival): int {
    $count = 0;
    foreach (matchesOf($player) as $id) {
        $match = readShared(matchFile($id));
        $seat = $match ? array_search($rival, $match->owners, true) : false;
        if ($seat !== false && !isOver($match, $seat) && $match->log[$seat] === []) $count++;
    }
    return $count;
}

/** The players of a match that ended or runs, for another one: they find it in their list. */
function rematchOwners(object $body, string $player, int $seats): ?object {
    if (!isset($body->rematch)) return null;
    $past = readShared(matchFile($body->rematch)) ?? refuse('unknown');
    if (!in_array($player, $past->owners, true) || count($past->owners) !== $seats || freeSeats($past)) refuse('unknown');
    foreach ($past->owners as $rival) {
        if ($rival === null || $rival === $player) continue;
        if (countUnanswered($player, $rival) >= MAX_UNANSWERED || !hasRoom($rival)) refuse('unanswered');
    }
    return $past;
}

function buildName(mixed $name): string {
    return is_string($name) && preg_match('/^[a-f0-9+]{1,200}$/D', $name) === 1 ? $name : refuse('bad-request');
}

function createMatch(object $body, string $player): never {
    if (!is_object($body->settings ?? null) || !is_int($body->seed ?? null) || !is_int($body->version ?? null)) refuse('bad-request');
    $wanted = $body->seats ?? null;
    if (!is_array($wanted) || !in_array(count($wanted), [2, 4], true)) refuse('bad-request');
    $wordOf = static fn(string $name) => static fn($one): string => is_string($one->$name ?? null) ? $one->$name : '';
    $kinds = array_map($wordOf('kind'), $wanted);
    $sides = array_count_values(array_map($wordOf('side'), $wanted));
    if (array_diff($kinds, ['me', 'friend', 'anyone', 'ai']) || count(array_keys($kinds, 'me', true)) !== 1) refuse('bad-request');
    if (($sides['a'] ?? 0) !== count($wanted) / 2 || ($sides['b'] ?? 0) !== count($wanted) / 2) refuse('bad-request');
    $mine = array_search('me', $kinds, true);
    $past = rematchOwners($body, $player, count($wanted));
    // a duel may be started from either seat, a team keeps its places
    $swap = $past && $past->owners[$mine] !== $player;
    if ($swap && count($wanted) !== 2) refuse('bad-request');
    if (!hasRoom($player)) refuse('too-many');
    $roster = $owners = $tokens = $open = [];
    foreach ($wanted as $at => $one) {
        $kind = $kinds[$at];
        $was = $swap ? 1 - $at : $at;
        $known = $kind === 'friend' && $past ? $past->owners[$was] : null;
        $chips = array_intersect_key(get_object_vars($past ? $past->roster[$was] : $one), array_flip(SEAT_CHIPS));
        $entry = match (true) {
            $kind === 'me' => $body->seat ?? null,
            $kind === 'ai' => $one,
            $known !== null => $past->roster[$was],
            default => (object) ['name' => '…'],
        };
        $roster[$at] = cleanSeat(is_object($entry) ? (object) ($chips + get_object_vars($entry)) : null, $one->side);
        if ($kind === 'ai') $roster[$at]->controller = 'ai';
        if ($kind === 'anyone') $open[] = $at;
        $owners[$at] = $kind === 'me' ? $player : $known;
        $tokens[$at] = $kind === 'ai' ? null : bin2hex(random_bytes(12));
    }
    $match = (object) [
        'version' => $body->version,
        'contentHash' => buildName($body->contentHash ?? null),
        'build' => buildName($body->build ?? null),
        'seed' => $body->seed,
        'settings' => smallPart($body->settings),
        'config' => smallPart($body->config ?? null),
        'maker' => $mine,
        'blindStart' => ($body->blindStart ?? null) === true,
        'roster' => $roster,
        'rosterRev' => 0,
        'open' => $open,
        'owners' => $owners,
        'tokens' => $tokens,
        'log' => array_fill(0, count($wanted), []),
        'rev' => array_fill(0, count($wanted), 0),
        'chat' => [],
        'roundAt' => time(),
        'updated' => time(),
    ];
    spend('match');
    tidy();
    if (count(glob(store('/matches/*.json')) ?: []) >= MAX_MATCHES) refuse('full');
    $id = bin2hex(random_bytes(8));
    if (@file_put_contents(matchFile($id), json_encode($match, JSON_STYLE), LOCK_EX) === false) refuse('storage');
    foreach (array_filter($owners) as $owner) noteMatch($owner, $id);
    if (freeSeats($match)) {
        changeList(store('/waiting.json'), static function (array &$waiting) use ($id, $match): void {
            $waiting[] = ['id' => $id, 'at' => time(), 'open' => $match->open !== [], 'plain' => $match->config === null, 'version' => $match->version, 'contentHash' => $match->contentHash, 'build' => $match->build];
        });
    }
    replyThen(['ok' => true, 'id' => $id, 'token' => $tokens[$mine], 'invites' => invitesOf($match, $mine)], static fn() => alertNew($id, $match, [$mine]));
}

/** The links still to be sent, for the player who made the match. */
function invitesOf(object $match, int $seat): array {
    if ($seat !== keeperOf($match)) return [];
    return array_map(static fn($at) => ['seat' => $at, 'side' => $match->roster[$at]->side, 'token' => $match->tokens[$at]], array_values(array_diff(freeSeats($match), $match->open)));
}

/** A free seat gets its owner; what the maker set on it (its army…) stays. */
function enter($handle, object $match, string $id, int $seat, string $player, object $entry): void {
    foreach (SEAT_CHIPS as $chip) {
        unset($entry->$chip);
        if (isset($match->roster[$seat]->$chip)) $entry->$chip = $match->roster[$seat]->$chip;
    }
    $match->owners[$seat] = $player;
    $match->roster[$seat] = $entry;
    $match->rosterRev++;
    $match->roundAt = time();
    $match->open = array_values(array_diff($match->open, [$seat]));
    saveMatch($handle, $match);
    noteMatch($player, $id);
}

function isSameBuild(array $waiting, object $body): bool {
    return $waiting['open'] && $waiting['version'] === ($body->version ?? null) && $waiting['contentHash'] === ($body->contentHash ?? null) && $waiting['build'] === ($body->build ?? $waiting['build']);
}

/** Nobody has to be there: a seat for anyone in the match asked for, else in the oldest one without special settings. */
function findMatch(object $body, string $player): never {
    $entry = cleanSeat($body->seat ?? null, 'b');
    if (!hasRoom($player)) refuse('too-many');
    $wanted = $body->id ?? null;
    $found = changeList(store('/waiting.json'), static function (array &$waiting) use ($body, $player, $entry, $wanted): ?array {
        foreach ($waiting as $i => $one) {
            if (!isSameBuild($one, $body) || ($wanted === null ? !$one['plain'] : $wanted !== $one['id'])) continue;
            $handle = @fopen(matchFile($one['id']), 'r+');
            $match = $handle && flock($handle, LOCK_EX) ? json_decode(stream_get_contents($handle)) : null;
            if ($match && $match->open && in_array($player, $match->owners, true)) continue;
            if (!$match || !$match->open || lostSide($match) !== null) {
                $waiting[$i]['open'] = false;
                continue;
            }
            $seat = $match->open[0];
            $entry->side = $match->roster[$seat]->side;
            enter($handle, $match, $one['id'], $seat, $player, $entry);
            $waiting[$i]['open'] = $match->open !== [];
            return ['id' => $one['id'], 'token' => $match->tokens[$seat]];
        }
        return null;
    });
    reply($found === null ? ['ok' => false, 'error' => 'none'] : ['ok' => true] + $found);
}

/** The matches with special settings that anyone may enter, oldest first. */
function listOpen(object $body, string $player): never {
    $found = [];
    foreach (readShared(store('/waiting.json')) ?? [] as $one) {
        if ($one->plain || !isSameBuild(get_object_vars($one), $body)) continue;
        $match = readShared(matchFile($one->id));
        if (!$match || !$match->open || lostSide($match) !== null || in_array($player, $match->owners, true)) continue;
        $names = array_values(array_filter(array_map(static fn($seat) => $match->owners[$seat] === null ? null : $match->roster[$seat]->name, array_keys($match->roster))));
        $found[] = ['id' => $one->id, 'names' => $names, 'seats' => count($match->roster), 'free' => count(freeSeats($match)), 'config' => $match->config];
        if (count($found) >= 10) break;
    }
    reply(['ok' => true, 'matches' => $found]);
}

/** Nobody came: the maker lets the AI have the free seats. */
function fillSeats(object $body, string $player): never {
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatOf($match, $body->token ?? null, $player);
    if ($seat !== keeperOf($match) || isOver($match, $seat)) refuse('too-late');
    $bots = is_array($body->bots ?? null) ? $body->bots : [];
    foreach (freeSeats($match) as $at) {
        $bot = $bots[$at] ?? null;
        $entry = cleanSeat(is_object($bot) ? $bot : null, $match->roster[$at]->side);
        $entry->controller = 'ai';
        foreach (SEAT_CHIPS as $chip) if (isset($match->roster[$at]->$chip)) $entry->$chip = $match->roster[$at]->$chip;
        $match->roster[$at] = $entry;
        $match->tokens[$at] = null;
    }
    $match->open = [];
    $match->rosterRev++;
    saveMatch($handle, $match);
    fclose($handle);
    replyThen(['ok' => true], static fn() => steamSync($body->id));
}

/** New name or picture; the loadout stays as at the start, and a default name given by the game replaces nothing. */
function renameSeat(object $known, object $fresh): bool {
    $before = json_encode($known);
    if (preg_match('/^Player\d{4}$/D', $fresh->name) !== 1) $known->name = $fresh->name;
    if (isset($fresh->avatar)) $known->avatar = $fresh->avatar;
    return json_encode($known) !== $before;
}

function joinMatch(object $body, string $player): never {
    if (!in_array($body->id ?? null, matchesOf($player), true) && !hasRoom($player)) refuse('too-many');
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatNamed($match, $body->token ?? null);
    $fresh = cleanSeat($body->seat ?? null, $match->roster[$seat]->side);
    if (isFree($match, $seat)) {
        if (in_array($player, $match->owners, true)) refuse('own-invite');
        enter($handle, $match, $body->id, $seat, $player, $fresh);
    } elseif ($match->owners[$seat] !== $player) refuse('not-yours');
    // the first time in a rematch: its loadout is the one of today
    elseif ($match->log[$seat] === [] && $seat !== $match->maker) enter($handle, $match, $body->id, $seat, $player, $fresh);
    elseif (renameSeat($match->roster[$seat], $fresh)) {
        $match->rosterRev++;
        saveMatch($handle, $match);
    }
    reply(['ok' => true]);
}

// --- playing -----------------------------------------------------------------

/** Adds the moves sent; a repeated send counts only once. */
function append(object $match, int $seat, int $from, array $messages): bool {
    $known = count($match->log[$seat]);
    if ($from < 0 || $from > $known) refuse('stale');
    $mine = endedRound($match->log[$seat]);
    $theirs = min(array_map(endedRound(...), array_diff_key($match->log, [$seat => true])));
    foreach ($messages as $i => $message) {
        if (!isWellFormed($message)) refuse('bad-request');
        if ($from + $i < $known) {
            if ($match->log[$seat][$from + $i] != $message) refuse('stale');
            continue;
        }
        if (!isInTurn($message, $mine, $theirs)) refuse('bad-request');
        $match->log[$seat][] = $message;
        $mine = max($mine, endOf($message));
    }
    if (strlen((string) json_encode($match->log[$seat], JSON_STYLE)) > MAX_LOG) refuse('too-big');
    return count($match->log[$seat]) > $known;
}

/** What it does is the game's business; a message the others could not even read would lock them out. */
function isWellFormed(mixed $message): bool {
    if (!in_array($message->type ?? null, KINDS, true) || !is_int($message->round ?? null)) return false;
    if ($message->type === 'action' && !is_string($message->action->kind ?? null)) return false;
    return strlen((string) json_encode($message, JSON_STYLE)) <= MAX_MESSAGE;
}

/** A seat only ever plays the round after the last one all have finished (or round 1, see playableAfter): nobody gets further ahead, or changes a round already seen. */
function isInTurn(object $message, int $mine, int $theirs): bool {
    return match ($message->type) {
        'action', 'undo' => $mine <= playableAfter($theirs) && $message->round === $mine + 1,
        'battleEnd' => $message->round >= 1 && $message->round <= min($mine, $theirs),
        default => $message->round === 0,
    };
}

/** A game chat message, or null: short text or a picture picked from its list. */
function cleanChat(mixed $line): ?object {
    $item = $line->item ?? null;
    if (!is_string($line->key ?? null) || preg_match('/^[a-f0-9]{16}$/D', $line->key) !== 1) return null;
    if (($item->kind ?? null) === 'emote' && is_string($item->id ?? null) && preg_match('/^[a-z0-9-]{1,30}$/D', $item->id) === 1) return (object) ['kind' => 'emote', 'id' => $item->id];
    if (($item->kind ?? null) !== 'text' || !is_string($item->text ?? null)) return null;
    $text = mb_substr(trim(preg_replace('/\p{Cc}+/u', ' ', $item->text) ?? ''), 0, CHAT_TEXT);
    return $text === '' ? null : (object) ['kind' => 'text', 'text' => $text];
}

/** Keeps the messages, seen by the other right away or when they return; a repeated send counts only once. */
function addChat(object $match, int $seat, array $lines): bool {
    $known = count($match->chat) ? end($match->chat)->seq : 0;
    $next = $known;
    foreach (array_slice($lines, 0, 10) as $line) {
        $item = cleanChat($line);
        if ($item && !in_array($line->key, array_column($match->chat, 'key'), true)) $match->chat[] = (object) ['seq' => ++$next, 'seat' => $seat, 'key' => $line->key, 'item' => $item];
    }
    $match->chat = array_slice($match->chat, -CHAT_LINES);
    return $next > $known;
}

/** Receives the moves of the seats this player writes, then returns what is new on every seat. */
function syncMatch(object $body, string $player): never {
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatOf($match, $body->token ?? null, $player);
    $before = awaitedSeats($match);
    $open = openRound($match);
    $changed = false;
    if (!isOver($match, $seat)) {
        foreach (is_object($body->sent ?? null) ? get_object_vars($body->sent) : [] as $at => $part) {
            if (!in_array((int) $at, writtenBy($match, $seat), true)) refuse('stale');
            if (!is_array($part->messages ?? null) || !is_int($part->from ?? null)) refuse('bad-request');
            // an AI only plays: it never gives up or ends the match
            if ((int) $at !== $seat && array_filter($part->messages, static fn($one) => !in_array($one->type ?? null, ['action', 'undo'], true))) refuse('bad-request');
            if (append($match, (int) $at, $part->from, $part->messages)) $changed = true;
        }
        if (hasSaid($match, $seat, 'quit')) handOver($match, $seat);
        if (openRound($match) > $open) $match->roundAt = time();
    }
    $spoken = addChat($match, $seat, is_array($body->chat ?? null) ? $body->chat : []);
    if ($changed || $spoken) saveMatch($handle, $match);
    $full = !empty($body->full);
    [$have, $rev] = array_map(static fn($known) => is_array($known) ? $known : [], [$body->have ?? null, $body->rev ?? null]);
    $answer = ['ok' => true, 'writes' => writtenBy($match, $seat), 'rev' => $match->rev, 'rosterRev' => $match->rosterRev, 'news' => []] + summary($match, $seat);
    foreach (array_keys($match->roster) as $at) {
        $isKnown = !$full && ($rev[$at] ?? null) === $match->rev[$at];
        $answer['news'][$at] = array_slice(visibleLog($match, $at, $seat), $isKnown ? max(0, (int) ($have[$at] ?? 0)) : 0);
    }
    if ($full || ($body->rosterRev ?? null) !== $match->rosterRev) $answer['roster'] = $match->roster;
    $heard = (int) ($body->heard ?? 0);
    $answer['chat'] = array_values(array_filter($match->chat, static fn($line) => $line->seq > $heard));
    if ($full) foreach (['contentHash', 'build', 'seed', 'settings'] as $field) $answer[$field] = $match->$field;
    fclose($handle);
    // a round has just opened: whoever could play already (round 1, right after the commander) now knows against whom
    $told = openRound($match) > $open ? [] : $before;
    replyThen($answer, static fn() => alertNew($body->id, $match, [...$told, $seat]));
}

/** The AI takes the seat of a player who gave up, unless that ends the match. */
function handOver(object $match, int $seat): void {
    if (lostSide($match) !== null) return;
    $match->roster[$seat]->controller = 'ai';
    $match->rosterRev++;
    $match->roundAt = time();
}

/** Nobody has to wait forever: who has not played for a week has given up. */
function goOn(object $body, string $player): never {
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatOf($match, $body->token ?? null, $player);
    $late = array_filter(array_keys($match->roster), static fn($at) => isLate($match, $at));
    if (isOver($match, $seat) || in_array($seat, $late, true) || !$late) refuse('too-late');
    $before = awaitedSeats($match);
    foreach ($late as $at) $match->log[$at][] = (object) ['type' => 'quit', 'round' => 0];
    foreach ($late as $at) handOver($match, $at);
    saveMatch($handle, $match);
    fclose($handle);
    replyThen(['ok' => true], static fn() => alertNew($body->id, $match, [...$before, $seat]));
}

/** Takes back the end of the turn just sent: only while a seat has not finished it, so the other side has seen nothing of this round. */
function reopenTurn(object $body, string $player): never {
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatOf($match, $body->token ?? null, $player);
    $last = end($match->log[$seat]);
    if (isOver($match, $seat) || !$last || ($last->action->kind ?? '') !== 'endDeployment' || openRound($match) >= $last->round) refuse('too-late');
    array_pop($match->log[$seat]);
    $match->rev[$seat]++;
    saveMatch($handle, $match);
    reply(['ok' => true]);
}

/** The same opponent has the same name for this player in every match; it says nothing about who they are. */
function rivalId(object $match, int $seat): ?string {
    $rival = count($match->owners) === 2 ? $match->owners[1 - $seat] : null;
    return $rival === null ? null : substr(hash('sha256', $match->owners[$seat] . $rival), 0, 12);
}

function listMatches(string $player): never {
    $found = [];
    foreach (['of', 'alerts'] as $folder) keepFresh("/$folder/$player.json");
    foreach (matchesOf($player) as $id) {
        $match = readShared(matchFile($id));
        $seat = $match ? array_search($player, $match->owners, true) : false;
        if ($seat === false) continue;
        $found[] = ['id' => $id, 'token' => $match->tokens[$seat], 'rival' => rivalId($match, $seat)] + summary($match, $seat) + ['invites' => invitesOf($match, $seat), 'mayFill' => $seat === keeperOf($match) && freeSeats($match) !== [], 'config' => $match->config];
    }
    replyThen(['ok' => true, 'matches' => $found], steamRetry(...));
}

// -----------------------------------------------------------------------------

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Cache-Control: no-store');
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') refuse('bad-request');
$raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1);
if (strlen($raw) > MAX_BODY) refuse('too-big');
$body = json_decode($raw);
if (!is_object($body)) refuse('bad-request');
prepareStore();
$player = playerOf($body);
match ($_GET['action'] ?? '') {
    'create' => createMatch($body, $player),
    'find' => findMatch($body, $player),
    'open' => listOpen($body, $player),
    'join' => joinMatch($body, $player),
    'fill' => fillSeats($body, $player),
    'sync' => syncMatch($body, $player),
    'reopen' => reopenTurn($body, $player),
    'goOn' => goOn($body, $player),
    'list' => listMatches($player),
    'linkCode' => linkCode($player),
    'linkDevice' => linkDevice($body, $player),
    'pushKey' => reply(['ok' => true, 'key' => pushPublicKey(serverKey())]),
    'alertOn' => alertOn($body, $player),
    'alertOff' => alertOff($body, $player),
    'steamLink' => steamLink($body, $player),
    'steamOpen' => steamOpen($body, $player),
    default => refuse('bad-request'),
};
