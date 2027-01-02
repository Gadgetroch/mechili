<?php
/**
 * "It's your turn" through Steam Game Notifications, for correspondence matches.
 * https://partner.steamgames.com/doc/features/game_notifications
 * Library loaded by correspondence.php, whose storage it uses; called alone, it answers nothing.
 *
 * Off unless STEAM_KEY_FILE names a readable file holding the publisher Web API key. Keep that file
 * outside the web folders. The key is read for each call, sent only in a request header, and never
 * written anywhere. The texts are tokens: steam_notifications/tokens.vdf goes into Steamworks.
 *
 * Storage, below correspondence/steam/:
 *   links/{player}.json      the Steam account a player has proven, and the app it runs
 *   matches/{id}.json        seats to notify, and per app the Steam session with what it was told last
 *   matches/{id}.news        what came in while the session was being sent
 *   sessions/{sessionid}.json the match of a session, for the click in Steam
 *   pending.json             matches Steam does not know the latest of yet
 *   asked.json, tickets.json who was asked to opt in, tickets already used
 */

const STEAM_HOST = 'https://partner.steam-api.com';
// what the desktop app passes to GetAuthTicketForWebApi: a ticket made for anything else is refused
const STEAM_IDENTITY = 'melodan';
// the game and its playtest
const STEAM_APPS = [4987230, 5115110];
const STEAM_TIMEOUT = 5;
// after a failure nothing is sent for a while; longer when the key is refused, Steam limits that address hard
const STEAM_PAUSE_DOWN = 60;
const STEAM_PAUSE_REFUSED = 3600;
const STEAM_RETRY_EVERY = 60;
const STEAM_RETRY_MATCHES = 5;
const STEAM_TICKETS = 2000;

function steamKey(): ?string {
    $file = getenv('STEAM_KEY_FILE');
    $key = $file ? trim((string) @file_get_contents($file, false, null, 0, 200)) : '';
    return preg_match('/^[A-Za-z0-9]{16,64}$/D', $key) === 1 ? $key : null;
}

/** Steam, or a stand-in on this machine for the check; anything else turns the feature off, so the key goes nowhere else. */
function steamHost(): ?string {
    $host = getenv('STEAM_API_URL') ?: STEAM_HOST;
    return $host === STEAM_HOST || preg_match('#^http://127\.0\.0\.1:\d{1,5}$#D', $host) === 1 ? $host : null;
}

function steamOn(): bool {
    return steamKey() !== null && steamHost() !== null;
}

function steamPrepare(): void {
    foreach (['', '/links', '/matches', '/sessions'] as $below) if (!is_dir(store("/steam$below"))) @mkdir(store("/steam$below"), 0750, true);
}

function steamPaused(): bool {
    clearstatcache();
    return @filemtime(store('/steam/paused')) > time();
}

/** One Web API call: the "response" object, or null and the HTTP status (0: not reached). */
function steamCall(string $method, array $fields, bool $post = true): array {
    $key = steamKey();
    $host = steamHost();
    if ($key === null || $host === null || steamPaused()) return [0, null];
    $query = http_build_query($fields);
    $context = stream_context_create([
        'http' => [
            'method' => $post ? 'POST' : 'GET',
            'header' => ["x-webapi-key: $key", 'Content-Type: application/x-www-form-urlencoded'],
            'content' => $post ? $query : '',
            'timeout' => STEAM_TIMEOUT, 'ignore_errors' => true, 'follow_location' => 0,
        ],
        'ssl' => ['verify_peer' => true, 'verify_peer_name' => true],
    ]);
    $stream = @fopen("$host/$method/v1/" . ($post ? '' : "?$query"), 'r', false, $context);
    $status = $stream ? (int) (explode(' ', stream_get_meta_data($stream)['wrapper_data'][0] ?? '')[1] ?? 0) : 0;
    $text = $stream ? stream_get_contents($stream) : '';
    if ($stream) fclose($stream);
    if ($status === 200) {
        // session ids are 64 bits: never a float
        $answer = json_decode((string) $text, true, 16, JSON_BIGINT_AS_STRING);
        return [200, is_array($answer['response'] ?? null) ? $answer['response'] : []];
    }
    error_log("steam: status $status on $method");
    $pause = in_array($status, [401, 403], true) ? STEAM_PAUSE_REFUSED : ($status === 0 || $status === 429 || $status >= 500 ? STEAM_PAUSE_DOWN : 0);
    if ($pause) @touch(store('/steam/paused'), time() + $pause);
    return [$status, null];
}

/** A Game Notifications call: its parameters go as one JSON object. */
function steamNotify(string $method, int $appid, array $input): array {
    return steamCall("IGameNotificationsService/$method", ['appid' => $appid, 'format' => 'json', 'input_json' => json_encode(['appid' => $appid] + $input, JSON_UNESCAPED_UNICODE)]);
}

// --- who is who on Steam -------------------------------------------------------

function steamLinkOf(string $player): ?object {
    return readShared(store("/steam/links/$player.json"));
}

/** Asked once per account and app; Steam itself shows the question and keeps the answer. */
function steamAsk(int $appid, string $steamid): void {
    $who = "$appid:$steamid";
    if (isset((readShared(store('/steam/asked.json')) ?? (object) [])->$who)) return;
    [$status] = steamNotify('RequestNotifications', $appid, ['steamid' => $steamid]);
    if ($status !== 200) return;
    changeList(store('/steam/asked.json'), static function (array &$asked) use ($who): void {
        $asked[$who] = time();
    });
}

/**
 * The account is the one Steam reads from the ticket, never one the client names. A ticket links one
 * player only; the same player may send it again.
 */
function steamLink(object $body, string $player): never {
    if (!steamOn()) reply(['ok' => true, 'on' => false]);
    steamPrepare();
    $ticket = $body->ticket ?? null;
    $appid = $body->appid ?? null;
    if (!is_string($ticket) || !ctype_xdigit($ticket) || strlen($ticket) % 2 || strlen($ticket) < 16 || strlen($ticket) > 5120 || !in_array($appid, STEAM_APPS, true)) refuse('bad-request');
    spend('steam');
    $used = hash('sha256', strtolower($ticket));
    $by = (readShared(store('/steam/tickets.json')) ?? (object) [])->$used ?? $player;
    if ($by !== $player) refuse('steam');
    [$status, $answer] = steamCall('ISteamUserAuth/AuthenticateUserTicket', ['appid' => $appid, 'ticket' => $ticket, 'identity' => STEAM_IDENTITY], false);
    $who = $answer['params'] ?? [];
    if ($status !== 200 || ($who['result'] ?? '') !== 'OK' || !is_string($who['steamid'] ?? null) || preg_match('/^\d{17}$/D', $who['steamid']) !== 1) refuse('steam');
    if (!empty($who['publisherbanned'])) {
        @unlink(store("/steam/links/$player.json"));
        refuse('steam');
    }
    $taken = changeList(store('/steam/tickets.json'), static function (array &$tickets) use ($used, $player): bool {
        if (($tickets[$used] ?? $player) !== $player) return true;
        $tickets = array_slice($tickets, -STEAM_TICKETS, null, true) + [$used => $player];
        return false;
    });
    if ($taken) refuse('steam');
    $link = ['steamid' => $who['steamid'], 'appid' => $appid];
    $changed = (array) steamLinkOf($player) !== $link;
    if (@file_put_contents(store("/steam/links/$player.json"), json_encode($link), LOCK_EX) === false) refuse('storage');
    // a new account on this device takes over the sessions of the running matches
    replyThen(['ok' => true, 'on' => true], static function () use ($appid, $who, $player, $changed): void {
        steamAsk($appid, $who['steamid']);
        if ($changed) foreach (matchesOf($player) as $id) steamSync($id);
    });
}

/** A second device of the same player brings the account along, if the first has none. */
function steamMoveLink(string $from, string $to): void {
    $old = store("/steam/links/$from.json");
    if (!is_file($old)) return;
    if (!is_file(store("/steam/links/$to.json"))) @rename($old, store("/steam/links/$to.json"));
    else @unlink($old);
}

/** The click in Steam: the match of a session, for a player who sits in it and nobody else. */
function steamOpen(object $body, string $player): never {
    $session = $body->sessionid ?? null;
    if (!is_string($session) || preg_match('/^\d{1,20}$/D', $session) !== 1) refuse('bad-request');
    $id = readShared(store("/steam/sessions/$session.json"))->match ?? refuse('unknown');
    $match = readShared(matchFile($id)) ?? refuse('unknown');
    $seat = array_search($player, $match->owners, true);
    if ($seat === false) refuse('not-yours');
    reply(['ok' => true, 'id' => $id, 'token' => $match->tokens[$seat]]);
}

// --- the sessions --------------------------------------------------------------

/**
 * What Steam should show now, per app: nothing for a match that is over or gone, and no seat of a
 * player who has nothing left to do. "ready" (Steam notifies) only for a seat the web would have notified.
 */
function steamWanted(?object $match, array $ready): array {
    if (!$match) return [];
    $apps = [];
    foreach (array_keys($match->roster) as $seat) {
        $player = $match->owners[$seat];
        if ($player === null || !isPlayed($match, $seat) || isOver($match, $seat) || !($link = steamLinkOf($player))) continue;
        ['round' => $round, 'opponent' => $opponent] = summary($match, $seat);
        $variables = [['key' => 'name', 'value' => $opponent ?? '…'], ['key' => 'round', 'value' => (string) $round]];
        $state = in_array($seat, $ready, true) ? 'ready' : 'waiting';
        // one account on two seats is one user to Steam: the seat that needs it wins
        if (($apps[$link->appid][$link->steamid]['state'] ?? '') === 'ready') continue;
        $apps[$link->appid][$link->steamid] = [
            'steamid' => $link->steamid,
            'state' => $state,
            'title' => ['token' => isTurnOf($match, $seat) ? '#melodan_your_turn' : '#melodan_waiting', 'variables' => []],
            'message' => ['token' => $round < 1 ? '#melodan_commander' : '#melodan_round', 'variables' => $variables],
        ];
    }
    $names = implode(', ', array_map(static fn($seat) => $seat->name, array_filter($match->roster, static fn($seat) => $seat->name !== '…')));
    $title = ['token' => '#melodan_match', 'variables' => [['key' => 'names', 'value' => $names]]];
    return array_map(static fn(array $users) => ['title' => $title, 'users' => array_values($users)], $apps);
}

function steamHash(array $wanted): string {
    return hash('sha256', (string) json_encode($wanted));
}

/** Creates, updates or deletes one session; returns the session as it is now, and whether Steam is up to date. */
function steamSend(string $id, int $appid, ?array $session, ?array $wanted): array {
    if ($wanted === null) {
        if ($session === null) return [null, true];
        [$status] = steamNotify('DeleteSession', $appid, ['sessionid' => $session['sessionid']]);
        // refused for good (the session is gone, say): nothing to retry
        if ($status !== 200 && !steamRefused($status)) return [$session, false];
        @unlink(store("/steam/sessions/{$session['sessionid']}.json"));
        return [null, true];
    }
    $told = steamHash($wanted);
    if ($session === null) {
        // a number of its own that fits 64 bits; Steam hands back the session id on a launch, not this
        [$status, $answer] = steamNotify('CreateSession', $appid, ['context' => (string) hexdec(substr($id, 0, 15))] + $wanted);
        $sessionid = (string) ($answer['sessionid'] ?? '');
        if ($status !== 200 || preg_match('/^\d{1,20}$/D', $sessionid) !== 1) return [null, false];
        @file_put_contents(store("/steam/sessions/$sessionid.json"), json_encode(['match' => $id]), LOCK_EX);
        return [['sessionid' => $sessionid, 'told' => $told], true];
    }
    [$status] = steamNotify('UpdateSession', $appid, ['sessionid' => $session['sessionid']] + $wanted);
    if ($status === 200) return [['sessionid' => $session['sessionid'], 'told' => $told], true];
    if (!steamRefused($status)) return [$session, false];
    // Steam no longer takes this session: a new one next time
    @unlink(store("/steam/sessions/{$session['sessionid']}.json"));
    return [null, false];
}

/** A refusal that trying again will not change; not one of the key (401, 403) or of the moment (429). */
function steamRefused(int $status): bool {
    return $status >= 400 && $status < 500 && !in_array($status, [401, 403, 429], true);
}

function steamPend(string $id, bool $wanted): void {
    changeList(store('/steam/pending.json'), static function (array &$pending) use ($id, $wanted): void {
        $pending = array_values(array_diff($pending, [$id]));
        if ($wanted) $pending[] = $id;
    });
}

/**
 * Brings Steam up to date with a match, as it is now. `$newlyReady`: the seats whose turn has just
 * come. Runs after the answer is sent, and holds no lock of the match: a slow Steam delays no move.
 * One request per match talks to Steam; the others leave their news and go, so they do not pile up.
 */
function steamSync(string $id, array $newlyReady = []): void {
    if (!steamOn()) return;
    steamPrepare();
    $file = store("/steam/matches/$id.json");
    $match = readShared(matchFile($id));
    $linked = $match && array_filter($match->owners, static fn($owner) => $owner !== null && is_file(store("/steam/links/$owner.json")));
    if (!$linked && !is_file($file)) {
        steamForget($id);
        return;
    }
    // noted before the lock is tried: whoever holds it looks again before leaving
    $news = store("/steam/matches/$id.news");
    changeList($news, static function (array &$seats) use ($newlyReady): void {
        $seats = [...$seats, ...$newlyReady, -1];
    });
    do {
        $handle = @fopen($file, 'c+');
        if (!$handle || !flock($handle, LOCK_EX | LOCK_NB)) return;
        steamRound($id, $handle, $file, $news);
        fclose($handle);
    } while (readShared($news));
}

/** One pass under the lock of the match's record: the newest state, sent if Steam was told something else. */
function steamRound(string $id, $handle, string $file, string $news): void {
    $newlyReady = changeList($news, static function (array &$seats): array {
        [$taken, $seats] = [$seats, []];
        return $taken;
    });
    $match = readShared(matchFile($id));
    $record = json_decode((string) stream_get_contents($handle), true) ?: ['ready' => [], 'apps' => []];
    $record['ready'] = array_values(array_intersect(array_unique([...$record['ready'], ...$newlyReady]), $match ? awaitedSeats($match) : []));
    $wanted = steamWanted($match, $record['ready']);
    $changed = array_filter(array_unique([...array_keys($wanted), ...array_keys($record['apps'])]), static fn($appid) => !isset($wanted[$appid]) || ($record['apps'][$appid]['told'] ?? null) !== steamHash($wanted[$appid]));
    // written down first: if this request dies on the way, a later one tries again
    if ($changed) steamPend($id, true);
    $done = true;
    foreach ($changed as $appid) {
        [$session, $ok] = steamSend($id, (int) $appid, $record['apps'][$appid] ?? null, $wanted[$appid] ?? null);
        if ($session === null) unset($record['apps'][$appid]);
        else $record['apps'][$appid] = $session;
        $done = $done && $ok;
    }
    overwrite($handle, json_encode($record, JSON_STYLE));
    if (!$done) return;
    steamForget($id);
    if (!$record['apps'] && (!$match || !array_filter(array_keys($match->roster), static fn($seat) => !isOver($match, $seat)))) {
        @unlink($file);
        @unlink($news);
    }
}

/** Nothing of this match is left to send. */
function steamForget(string $id): void {
    if (in_array($id, (array) (readShared(store('/steam/pending.json')) ?? []), true)) steamPend($id, false);
}

/** What Steam missed, a few matches at a time, at most once a minute: no cron needed. */
function steamRetry(): void {
    if (!steamOn() || steamPaused()) return;
    $marker = store('/steam/retried');
    if (@filemtime($marker) > time() - STEAM_RETRY_EVERY) return;
    steamPrepare();
    @touch($marker);
    foreach (array_slice((array) (readShared(store('/steam/pending.json')) ?? []), 0, STEAM_RETRY_MATCHES) as $id) steamSync((string) $id);
}

/** Matches removed by age leave their sessions to the next retry. */
function steamTidy(): void {
    foreach (glob(store('/steam/matches/*.json')) ?: [] as $file) {
        $id = basename($file, '.json');
        if (!is_file(matchFile($id))) steamPend($id, true);
    }
}
