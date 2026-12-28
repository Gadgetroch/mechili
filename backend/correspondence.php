<?php
/**
 * Correspondence matches: two players, never online at the same time. The server keeps both seats'
 * moves, hides a round's moves until both sides have finished it, and never runs the simulation.
 *
 * Who is who: every browser holds a random secret (`key`, 32 bytes, src/game/playerKey.ts) and sends
 * it with each request; only its SHA-256 is stored. A seat belongs to the first player who enters it.
 * So a name proves nothing, an invitation works once, and a copied match address opens nothing. A
 * second device joins the same player with a one-time code (linkCode / linkDevice).
 *
 * Storage, below players/ (denied to browsers, left alone by the deploy):
 *   correspondence/matches/{id}.json    correspondence/of/{player}.json     match ids of a player
 *   correspondence/alerts/{player}.json browsers to notify, with their texts
 *   correspondence/devices/{hash}.json  correspondence/codes/{hash}.json    correspondence/open.json
 *
 * POST ?action=… with a JSON body that always holds `key`; answers { ok, … } or { ok: false, error }.
 *   create     { version, contentHash, seed, settings, seat, open?, rematch? } → { id, token, invite? }
 *   find       { version, contentHash, seat } → { id, token } the oldest open match, or error `none`
 *   join       { id, token, seat }            enters a seat, or refreshes its name and picture
 *   sync       { id, token, from, messages, have, heard, chat, full? }
 *   reopen     { id, token }                  takes back the end of a turn the opponent has not answered
 *   list       → { matches }                  linkCode → { code }       linkDevice { code }
 *   pushKey    → { key }                      alertOn { endpoint, keys, texts }     alertOff { endpoint }
 */

require __DIR__ . '/push.php';

const MAX_BODY = 600000;
const MAX_FILE = 8000000;
const MAX_MATCHES = 5000;
const MAX_RUNNING = 20;
const MAX_LISTED = 60;
const KEEP_SECONDS = 90 * 24 * 3600;
const CODE_SECONDS = 600;
const CREATE_COOLDOWN = 5;
// matches started against one player who has not played in them yet
const MAX_UNANSWERED = 3;
// browsers of one player that are notified
const MAX_ALERTED = 5;
// the most the game shows, and the length it allows
const CHAT_LINES = 100;
const CHAT_TEXT = 120;
const KINDS = ['action', 'undo', 'battleEnd', 'quit', 'over'];
const JSON_STYLE = JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION;

function store(string $below = ''): string {
    return (getenv('CORRESPONDENCE_DIR') ?: __DIR__ . '/players/correspondence') . $below;
}

function prepareStore(): void {
    foreach (['', '/matches', '/of', '/devices', '/codes', '/alerts'] as $below) if (!is_dir(store($below))) @mkdir(store($below), 0750, true);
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

/** The file is already locked; false if the disk did not take everything. */
function overwrite($handle, string $text): bool {
    rewind($handle);
    return fwrite($handle, $text) === strlen($text) && ftruncate($handle, strlen($text)) && fflush($handle);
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
    return [$handle, json_decode(stream_get_contents($handle))];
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
    return readShared(store("/devices/$device.json"))->player ?? $device;
}

function matchesOf(string $player): array {
    return readShared(store("/of/$player.json")) ?? [];
}

function noteMatch(string $player, string $id): void {
    changeList(store("/of/$player.json"), static function (array &$ids) use ($id): void {
        $ids = array_slice(array_values(array_unique([$id, ...$ids])), 0, MAX_LISTED);
    });
}

/** A code to read on one device and type on the other: 60 random bits, ten minutes, once. */
function linkCode(string $player): never {
    foreach (glob(store('/codes/*.json')) ?: [] as $file) if (filemtime($file) < time() - CODE_SECONDS) @unlink($file);
    $letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    $code = '';
    for ($i = 0; $i < 12; $i++) $code .= $letters[random_int(0, 31)];
    if (@file_put_contents(store('/codes/' . hash('sha256', $code) . '.json'), json_encode(['player' => $player])) === false) refuse('storage');
    reply(['ok' => true, 'code' => implode('-', str_split($code, 4))]);
}

/** This device becomes one more device of the code's player, and brings its own matches along. */
function linkDevice(object $body, string $before): never {
    $code = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', is_string($body->code ?? null) ? $body->code : '') ?? '');
    $file = store('/codes/' . hash('sha256', $code) . '.json');
    $player = readShared($file)->player ?? null;
    // whoever removes the file has the code: two requests at once cannot both use it
    if (!$player || filemtime($file) < time() - CODE_SECONDS || !@unlink($file)) refuse('bad-code');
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
    reply(['ok' => true]);
}

/** The seat a token names, whoever asks. */
function seatNamed(object $match, mixed $token): int {
    foreach ($match->tokens as $seat => $known) if (is_string($token) && hash_equals($known, $token)) return $seat;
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
    setAlerted($player, $device);
    reply(['ok' => true]);
}

function alertOff(object $body, string $player): never {
    if (is_string($body->endpoint ?? null)) setAlerted($player, (object) ['endpoint' => $body->endpoint]);
    reply(['ok' => true]);
}

/** Is this seat the one to play? */
function isAwaited(object $match, int $seat): bool {
    return $match->owners[$seat] !== null && !isOver($match) && summary($match, $seat)['myTurn'];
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
    $ended = -1;
    foreach ($log as $message) {
        if ($message->type !== 'action') continue;
        $kind = $message->action->kind ?? '';
        if ($kind === 'endDeployment' || ($kind === 'chooseCard' && $message->round === 0)) $ended = max($ended, $message->round);
    }
    return $ended;
}

function isOver(object $match): bool {
    foreach ($match->log as $log) {
        foreach ($log as $message) if ($message->type === 'quit' || $message->type === 'over') return true;
    }
    return false;
}

/** The opponent's moves this seat is allowed to see. */
function visibleLog(object $match, int $seat): array {
    $open = min(endedRound($match->log[0]), endedRound($match->log[1]));
    return array_values(array_filter($match->log[1 - $seat], static fn($m) => $m->type === 'quit' || $m->round <= $open));
}

function summary(object $match, int $seat): array {
    $mine = endedRound($match->log[$seat]);
    $theirs = endedRound($match->log[1 - $seat]);
    return [
        'joined' => $match->owners[1] !== null,
        'open' => $match->open,
        'opponent' => $match->owners[1] !== null || $seat === 1 ? $match->roster[1 - $seat]->name : null,
        'round' => min($mine, $theirs) + 1,
        'myTurn' => $mine <= $theirs,
        'over' => isOver($match),
        'updated' => $match->updated,
        'version' => $match->version,
    ];
}

function cleanSeat(mixed $entry, string $side): object {
    if (!is_object($entry) || !is_string($entry->name ?? null) || trim($entry->name) === '') refuse('bad-seat');
    $clean = (object) ['side' => $side, 'controller' => 'human', 'name' => mb_strcut(trim(strip_tags($entry->name)), 0, 40)];
    if (isset($entry->loadout)) $clean->loadout = $entry->loadout;
    $avatar = $entry->avatar ?? null;
    if (is_string($avatar) && strlen($avatar) < 200000 && preg_match('#^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$#D', $avatar) === 1) $clean->avatar = $avatar;
    return $clean;
}

// --- starting and entering ---------------------------------------------------

function mayCreate(): bool {
    $from = hash('sha256', $_SERVER['REMOTE_ADDR'] ?? '?');
    return changeList(store('/created.json'), static function (array &$last) use ($from): bool {
        $last = array_filter($last, static fn($at) => $at > time() - CREATE_COOLDOWN);
        if (isset($last[$from])) return false;
        $last[$from] = time();
        return true;
    });
}

/** Matches between these two that the second one has not played in yet. */
function countUnanswered(string $player, string $rival): int {
    $count = 0;
    foreach (matchesOf($player) as $id) {
        $match = readShared(matchFile($id));
        $seat = $match ? array_search($rival, $match->owners, true) : false;
        if ($seat !== false && !isOver($match) && $match->log[$seat] === []) $count++;
    }
    return $count;
}

/** The opponent of a match already shared, for another one: they find it in their list. */
function rematchSeat(object $body, string $player): ?array {
    if (!isset($body->rematch)) return null;
    $past = readShared(matchFile($body->rematch)) ?? refuse('unknown');
    $seat = array_search($player, $past->owners, true);
    if ($seat === false || $past->owners[1 - $seat] === null) refuse('unknown');
    if (countUnanswered($player, $past->owners[1 - $seat]) >= MAX_UNANSWERED) refuse('unanswered');
    $entry = $past->roster[1 - $seat];
    $entry->side = 'b';
    return [$past->owners[1 - $seat], $entry];
}

function createMatch(object $body, string $player): never {
    if (!is_object($body->settings ?? null) || !is_int($body->seed ?? null) || !is_int($body->version ?? null)) refuse('bad-request');
    $seat = cleanSeat($body->seat ?? null, 'a');
    [$rival, $rivalSeat] = rematchSeat($body, $player) ?? [null, null];
    $running = 0;
    foreach (matchesOf($player) as $known) if (($match = readShared(matchFile($known))) && !isOver($match)) $running++;
    if ($running >= MAX_RUNNING) refuse('too-many');
    if (!mayCreate()) refuse('wait');
    $files = glob(store('/matches/*.json')) ?: [];
    foreach ($files as $file) if (filemtime($file) < time() - KEEP_SECONDS) @unlink($file);
    if (count($files) >= MAX_MATCHES) refuse('full');
    $id = bin2hex(random_bytes(8));
    $open = $rival === null && !empty($body->open);
    $match = (object) [
        'version' => $body->version,
        'contentHash' => (string) ($body->contentHash ?? ''),
        'seed' => $body->seed,
        'settings' => $body->settings,
        'roster' => [$seat, $rivalSeat ?? (object) ['side' => 'b', 'controller' => 'human', 'name' => '…']],
        'open' => $open,
        'owners' => [$player, $rival],
        'tokens' => [bin2hex(random_bytes(12)), bin2hex(random_bytes(12))],
        'log' => [[], []],
        'chat' => [],
        'updated' => time(),
    ];
    if (@file_put_contents(matchFile($id), json_encode($match, JSON_STYLE), LOCK_EX) === false) refuse('storage');
    noteMatch($player, $id);
    if ($rival !== null) noteMatch($rival, $id);
    if ($open) {
        changeList(store('/open.json'), static function (array &$waiting) use ($id, $match): void {
            $waiting[] = ['id' => $id, 'version' => $match->version, 'contentHash' => $match->contentHash];
        });
    }
    replyThen(
        ['ok' => true, 'id' => $id, 'token' => $match->tokens[0]] + ($rival === null ? ['invite' => $match->tokens[1]] : []),
        static fn() => isAwaited($match, 1) && alertSeat($id, $match, 1),
    );
}

/** The second seat gets its owner; the match leaves the open ones. */
function enter($handle, object $match, string $id, string $player, object $entry): void {
    $match->owners[1] = $player;
    $match->roster[1] = $entry;
    $match->open = false;
    saveMatch($handle, $match);
    noteMatch($player, $id);
}

/** Nobody has to be there: takes the oldest match that waits for anyone, on the same build. */
function findMatch(object $body, string $player): never {
    $entry = cleanSeat($body->seat ?? null, 'b');
    $found = changeList(store('/open.json'), static function (array &$waiting) use ($body, $player, $entry): ?array {
        foreach ($waiting as $i => ['id' => $id, 'version' => $version, 'contentHash' => $hash]) {
            if ($version !== ($body->version ?? null) || $hash !== ($body->contentHash ?? null)) continue;
            $handle = @fopen(matchFile($id), 'r+');
            $match = $handle && flock($handle, LOCK_EX) ? json_decode(stream_get_contents($handle)) : null;
            if ($match && $match->open && $match->owners[0] === $player) continue;
            unset($waiting[$i]);
            if (!$match || !$match->open || isOver($match)) continue;
            enter($handle, $match, $id, $player, $entry);
            $waiting = array_values($waiting);
            return ['id' => $id, 'token' => $match->tokens[1]];
        }
        $waiting = array_values($waiting);
        return null;
    });
    reply($found === null ? ['ok' => false, 'error' => 'none'] : ['ok' => true] + $found);
}

/** New name or picture; the loadout stays as at the start, and a default name given by the game replaces nothing. */
function renameSeat(object $known, object $fresh): bool {
    $before = json_encode($known);
    if (preg_match('/^Player\d{4}$/D', $fresh->name) !== 1) $known->name = $fresh->name;
    if (isset($fresh->avatar)) $known->avatar = $fresh->avatar;
    return json_encode($known) !== $before;
}

function joinMatch(object $body, string $player): never {
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatNamed($match, $body->token ?? null);
    $fresh = cleanSeat($body->seat ?? null, $seat === 0 ? 'a' : 'b');
    if ($match->owners[$seat] === null) {
        if ($match->owners[0] === $player) refuse('own-invite');
        enter($handle, $match, $body->id, $player, $fresh);
    } elseif ($match->owners[$seat] !== $player) refuse('not-yours');
    // the first time in a rematch: its loadout is the one of today
    elseif ($match->log[$seat] === [] && $seat === 1) {
        $match->roster[1] = $fresh;
        saveMatch($handle, $match);
    } elseif (renameSeat($match->roster[$seat], $fresh)) saveMatch($handle, $match);
    reply(['ok' => true]);
}

// --- playing -----------------------------------------------------------------

/** Adds the moves sent; a repeated send counts only once. */
function append(object $match, int $seat, int $from, array $messages): bool {
    $known = count($match->log[$seat]);
    if ($from < 0 || $from > $known) refuse('stale');
    foreach ($messages as $i => $message) {
        if (!in_array($message->type ?? null, KINDS, true) || !is_int($message->round ?? null)) refuse('bad-request');
        if ($from + $i >= $known) $match->log[$seat][] = $message;
        elseif ($match->log[$seat][$from + $i] != $message) refuse('stale');
    }
    return count($match->log[$seat]) > $known;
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

/** Receives this seat's moves, then returns everything it can see beyond "have". */
function syncMatch(object $body, string $player): never {
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatOf($match, $body->token ?? null, $player);
    $sent = is_array($body->messages ?? null) ? $body->messages : [];
    $waited = !isAwaited($match, 1 - $seat);
    $played = $sent && append($match, $seat, (int) ($body->from ?? -1), $sent);
    $spoken = addChat($match, $seat, is_array($body->chat ?? null) ? $body->chat : []);
    if ($played || $spoken) saveMatch($handle, $match);
    $answer = ['ok' => true, 'seat' => $seat, 'count' => count($match->log[$seat])] + summary($match, $seat);
    $answer['theirs'] = array_slice(visibleLog($match, $seat), max(0, (int) ($body->have ?? 0)));
    $heard = (int) ($body->heard ?? 0);
    $answer['chat'] = array_values(array_filter($match->chat, static fn($line) => $line->seq > $heard));
    if (!empty($body->full)) {
        $answer['mine'] = $match->log[$seat];
        foreach (['contentHash', 'seed', 'settings', 'roster'] as $field) $answer[$field] = $match->$field;
    }
    fclose($handle);
    replyThen($answer, static fn() => $waited && isAwaited($match, 1 - $seat) && alertSeat($body->id, $match, 1 - $seat));
}

/** Takes back the end of the turn just sent: only while the opponent has not finished theirs, so has seen nothing of this round. */
function reopenTurn(object $body, string $player): never {
    [$handle, $match] = openMatch($body->id ?? null);
    $seat = seatOf($match, $body->token ?? null, $player);
    $last = end($match->log[$seat]);
    if (isOver($match) || !$last || ($last->action->kind ?? '') !== 'endDeployment' || endedRound($match->log[1 - $seat]) >= $last->round) refuse('too-late');
    array_pop($match->log[$seat]);
    saveMatch($handle, $match);
    reply(['ok' => true]);
}

/** The same opponent has the same name for this player in every match; it says nothing about who they are. */
function rivalId(object $match, int $seat): ?string {
    $rival = $match->owners[1 - $seat];
    return $rival === null ? null : substr(hash('sha256', $match->owners[$seat] . $rival), 0, 12);
}

function listMatches(string $player): never {
    $found = [];
    foreach (matchesOf($player) as $id) {
        $match = readShared(matchFile($id));
        $seat = $match ? array_search($player, $match->owners, true) : false;
        if ($seat === false) continue;
        $found[] = ['id' => $id, 'token' => $match->tokens[$seat], 'rival' => rivalId($match, $seat)] + summary($match, $seat) + ($match->owners[1] === null ? ['invite' => $match->tokens[1]] : []);
    }
    reply(['ok' => true, 'matches' => $found]);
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
    'join' => joinMatch($body, $player),
    'sync' => syncMatch($body, $player),
    'reopen' => reopenTurn($body, $player),
    'list' => listMatches($player),
    'linkCode' => linkCode($player),
    'linkDevice' => linkDevice($body, $player),
    'pushKey' => reply(['ok' => true, 'key' => pushPublicKey(serverKey())]),
    'alertOn' => alertOn($body, $player),
    'alertOff' => alertOff($body, $player),
    default => refuse('bad-request'),
};
