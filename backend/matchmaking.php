<?php
/**
 * MECHILI matchmaking + public lobby endpoint.
 *
 * Bundled at backend/matchmaking.php and deployed with the game.
 *
 * Protocol (all GET, JSON responses):
 *   ?action=join&peer=<peerjs-id>
 *       Quick match: pair with another waiting quick-match peer, or queue.
 *       {"match":"<their-peer-id>"|null}
 *   ?action=host&peer=<peerjs-id>&name=<display-name>&mode=<1v1|2v2>&token=<owner-token>
 *       Register a public custom room (heartbeat via repeat calls).
 *       mode is a display/routing hint only (default "1v1") — the room list
 *       shows it so a joiner knows which connection flow to use.
 *       `token`: omit on first registration (a room name/peer is public —
 *       derived deterministically from the display name — so without this,
 *       anyone who can COMPUTE another room's peer id from its name could
 *       silently hijack or evict it). The response's own `token` must be
 *       echoed back on every later call for the SAME peer (heartbeats too);
 *       a mismatched token is rejected rather than allowed to overwrite.
 *       {"ok":true,"token":"..."} or {"error":"..."}
 *   ?action=list
 *       Open public rooms AND currently-running (spectatable) matches:
 *       {"rooms":[{"name":"...","peer":"...","mode":"...","kind":"lobby"|"spectate",
 *                  "roster":[{"name":"...","side":"a"|"b","connected":true}],
 *                  "round":1,"data":{...}}]}
 *       `kind=lobby` rows are joinable (waiting for a player); `kind=spectate`
 *       rows are a running match — connect to `peer` as a spectator instead.
 *       `roster`/`round`/`data` are only ever present on `kind=spectate` rows
 *       (see spectate-register) — a menu can match its own player name
 *       against `roster` to offer "resume your match" instead of "spectate".
 *       (`token` is never included here — ownership secret, display-only fields only.)
 *   ?action=leave&peer=<peerjs-id>&token=<owner-token>
 *       Remove the caller's queue, lobby, or spectate entry. `token` must
 *       match the entry's own (a mismatch — or missing token where the
 *       entry has one — refuses the removal instead of silently allowing
 *       anyone who knows the peer id to evict someone else's room).
 *   ?action=spectate-register&peer=<peerjs-id>&name=<room-name>&mode=<1v1|2v2>
 *                             &roster=<json>&round=<n>&data=<json>&token=<owner-token>
 *       Register/heartbeat a live match's spectator broadcast endpoint —
 *       same shape (and same token rule) as ?action=host, but tagged
 *       kind=spectate and kept alive for the WHOLE match (not just
 *       pre-match), so a match stays discoverable-for-watching after it
 *       starts. Shown by ?action=list.
 *       {"ok":true,"token":"..."} or {"error":"..."}
 *       `roster` is a JSON array of {name, side, connected} — refreshed every
 *       heartbeat, so it reflects drops/reconnects/AI-takeovers live.
 *       `round`/`data` are opaque passthrough (round: current round number;
 *       data: whatever extra display info a future menu wants — map, etc.)
 *   ?action=spectate-lookup&name=<room-name>
 *       Find a live match's spectate endpoint by room name.
 *       {"peer":"<peerjs-id>"|null}
 *
 * Entries not refreshed for TTL seconds are deleted automatically.
 * Clients heartbeat every 5s, so TTL 15s means "gone".
 */

const TTL = 15;
require __DIR__ . '/db.php';

header('Content-Type: application/json');
header('Access-Control-Allow-Origin: *');
header('Cache-Control: no-store');

$action = $_GET['action'] ?? '';
$peer = $_GET['peer'] ?? '';
$name = trim($_GET['name'] ?? '');
$mode = trim($_GET['mode'] ?? '1v1');
if (!in_array($mode, ['1v1', '2v2'], true)) $mode = '1v1';
// caller-supplied proof of ownership for an existing entry — see the
// 'host'/'spectate-register'/'leave' handlers below. Never echoed back
// via ?action=list/spectate-lookup.
$token = $_GET['token'] ?? '';
if (strlen($token) > 64) $token = '';

/** Does $entry belong to the caller? True for a brand-new registration
 *  (no prior entry for this peer) or an entry with no stored token at all
 *  (a pre-existing/legacy entry from before this check existed — treated
 *  as unclaimed rather than breaking every already-open room on deploy).
 *  Otherwise the caller's token must match exactly. */
function ownsEntry(?array $entry, string $token): bool {
    if ($entry === null) return true;
    $stored = $entry['token'] ?? '';
    if ($stored === '') return true;
    return hash_equals($stored, $token);
}

/** decodes a caller-supplied JSON param defensively — bad/oversized input
 *  becomes null rather than being stored. */
function decodeJsonParam(?string $raw, int $maxLen) {
    if ($raw === null || $raw === '' || strlen($raw) > $maxLen) return null;
    $v = json_decode($raw, true);
    return $v === null && $raw !== 'null' ? null : $v;
}
/** `roster` has a well-defined client-side shape (RoomRosterEntry[] — see
 *  net.ts) and is echoed VERBATIM to every polling client via ?action=list,
 *  which trusts it enough to index into by seat and render directly —
 *  decodeJsonParam alone only proves it's valid JSON, not that it's an
 *  array of the expected shape, so a malformed roster (e.g. a bare number,
 *  or an array of non-objects) would previously have been stored and
 *  handed to every OTHER client's renderer as-is. */
function validRosterShape($v): bool {
    if (!is_array($v)) return false;
    foreach ($v as $entry) {
        if (!is_array($entry)) return false;
        if (!isset($entry['name']) || !is_string($entry['name'])) return false;
        if (!isset($entry['side']) || !in_array($entry['side'], ['a', 'b'], true)) return false;
        if (!isset($entry['connected']) || !is_bool($entry['connected'])) return false;
        if (isset($entry['aiControlled']) && !is_bool($entry['aiControlled'])) return false;
    }
    return true;
}
$rosterParam = decodeJsonParam($_GET['roster'] ?? null, 2000);
if ($rosterParam !== null && !validRosterShape($rosterParam)) $rosterParam = null;
$dataParam = decodeJsonParam($_GET['data'] ?? null, 2000);
$roundParam = isset($_GET['round']) ? max(0, min(9999, (int) $_GET['round'])) : null;

function fail(string $error, int $code): never {
    http_response_code($code);
    echo json_encode(['error' => $error]);
    exit;
}

/** @return array{0:array,1:int} a room name is shown to everybody: it has to be valid text */
function registerRoom(PDO $db, string $kind, string $peer, string $name, string $mode, string $token, array $extra = []): array {
    if ($name === '' || !mb_check_encoding($name, 'UTF-8') || mb_strlen($name, 'UTF-8') > 32) {
        return [['error' => 'bad room name'], 400];
    }
    $existing = findRoom($db, $peer);
    if (!ownsEntry($existing, $token)) {
        return [['error' => 'peer id already registered by someone else'], 403];
    }
    // reuse the existing owner token across heartbeats; mint a fresh one
    // only for a genuinely new (or previously unclaimed) entry
    $ownToken = ($existing['token'] ?? '') !== '' ? $existing['token'] : bin2hex(random_bytes(16));
    // one entry per peer id
    removeRoom($db, $peer);
    addRoom($db, ['peer' => $peer, 'kind' => $kind, 'name' => $name, 'mode' => $mode, 'token' => $ownToken] + $extra);
    return [['ok' => true, 'token' => $ownToken], 200];
}

function findRoom(PDO $db, string $peer): ?array {
    return dbQuery($db, 'SELECT token FROM rooms WHERE peer = ?', [$peer])->fetch() ?: null;
}

function removeRoom(PDO $db, string $peer): void {
    dbQuery($db, 'DELETE FROM rooms WHERE peer = ?', [$peer]);
}

function addRoom(PDO $db, array $room): void {
    dbQuery($db, 'INSERT INTO rooms (peer, kind, name, mode, token, roster, round, data, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        $room['peer'], $room['kind'], $room['name'] ?? null, $room['mode'] ?? null, $room['token'] ?? null,
        $room['roster'] ?? null, $room['round'] ?? null, $room['data'] ?? null, time(),
    ]);
}

function listRooms(PDO $db): array {
    $open = [];
    $rooms = dbQuery($db, "SELECT name, peer, mode, kind, roster, round, data FROM rooms
        WHERE ts >= ? AND kind IN ('lobby', 'spectate') ORDER BY seq", [time() - TTL]);
    foreach ($rooms as $r) {
        $row = ['name' => $r['name'], 'peer' => $r['peer'], 'mode' => $r['mode'], 'kind' => $r['kind']];
        if ($r['kind'] === 'spectate') {
            if ($r['roster'] !== null) $row['roster'] = json_decode($r['roster'], true);
            if ($r['round'] !== null) $row['round'] = $r['round'];
            if ($r['data'] !== null) $row['data'] = json_decode($r['data'], true);
        }
        $open[] = $row;
    }
    return $open;
}

/** @return array{0:array,1:int} everything that needs a peer id; runs inside dbWrite() */
function changeRooms(PDO $db, string $action, string $peer, string $name, string $mode, string $token, array $extra): array {
    // prune stale entries
    dbQuery($db, 'DELETE FROM rooms WHERE ts < ?', [time() - TTL]);

    if ($action === 'leave') {
        if (!ownsEntry(findRoom($db, $peer), $token)) return [['error' => 'token mismatch'], 403];
        removeRoom($db, $peer);
        return [['ok' => true], 200];
    }
    if ($action === 'host') return registerRoom($db, 'lobby', $peer, $name, $mode, $token);
    if ($action === 'spectate-register') return registerRoom($db, 'spectate', $peer, $name, $mode, $token, $extra);
    if ($action === 'join') { // quick match only, never pairs with lobby hosts
        $match = dbQuery($db, "SELECT peer FROM rooms WHERE kind = 'queue' AND peer <> ? ORDER BY seq LIMIT 1", [$peer])->fetchColumn();
        removeRoom($db, $peer);
        if ($match === false) addRoom($db, ['peer' => $peer, 'kind' => 'queue']);
        else removeRoom($db, $match);
        return [['match' => $match === false ? null : $match], 200];
    }
    return [['error' => 'bad action'], 400];
}

try {
    if ($action === 'list') {
        echo json_encode(['rooms' => listRooms(db())]);
        exit;
    }

    if ($action === 'spectate-lookup') {
        if ($name === '' || mb_strlen($name, 'UTF-8') > 32) fail('bad room name', 400);
        $found = dbQuery(db(), "SELECT peer FROM rooms WHERE kind = 'spectate' AND name = ? AND ts >= ? ORDER BY seq LIMIT 1", [$name, time() - TTL])->fetchColumn();
        echo json_encode(['peer' => $found === false ? null : $found]);
        exit;
    }

    if ($peer === '' || strlen($peer) > 128 || !preg_match('/^[A-Za-z0-9_-]+$/', $peer)) fail('bad peer id', 400);

    $extra = [
        'roster' => $rosterParam === null ? null : json_encode($rosterParam),
        'round' => $roundParam,
        'data' => $dataParam === null ? null : json_encode($dataParam),
    ];
    [$answer, $code] = dbWrite(db(), static fn(PDO $db): array => changeRooms($db, $action, $peer, $name, $mode, $token, $extra));
    http_response_code($code);
    echo json_encode($answer);
} catch (DbBusy $e) {
    fail('lock failed', 500);
} catch (DbUnavailable $e) {
    fail('database unavailable', 500);
} catch (Throwable $e) {
    fail('server error', 500);
}
