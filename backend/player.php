<?php
/**
 * MECHILI open-track player profiles + soft Elo MMR.
 *
 * Username is identity. Optional password (no email reset — forget it, lose
 * the name). Steam builds use a separate stack later.
 *
 * Storage: SQLite, see db.php.
 *
 * Protocol (JSON, CORS open):
 *   GET  ?action=probe&name=
 *       { exists, hasPassword }
 *   POST ?action=claim  { name, password?, setPassword?, token? }
 *       Claim / create / unlock. { ok, player, token } or needsPassword / wrongPassword
 *   GET  ?action=hello&name=&token=
 *       Resume session or open unprotected profile. May return needsPassword.
 *   POST ?action=result  { …, token? }
 *       Elo for mp; if local name is protected, token required.
 *   GET  ?action=ladder&limit=
 *   GET  ?action=get&name=
 *   POST ?action=avatar  { name, token?, avatar }
 *       Set/clear profile avatar (data URL). { ok, player } — player includes avatar.
 */

require __DIR__ . '/db.php';

const DEFAULT_MMR = 1000;
const ELO_K = 32;
const MAX_NAME = 32;
const MAX_LADDER = 100;
const MIN_PASSWORD = 4;
const MAX_PASSWORD = 64;
const SESSION_TTL = 90 * 24 * 3600;
/** Soft cap matching Melodan client (184² webp/jpeg data URL). */
const MAX_AVATAR_CHARS = 200000;
const TRACK = 'open';
/** Brand-new account creation is unauthenticated and writes to disk
 *  (potentially a full ~200KB avatar payload, via handleAvatar's own
 *  fallback-create path) at zero cost to the caller — a scripted loop with
 *  a fresh name each time had no cooldown at all before this. */
const ACCOUNT_CREATE_COOLDOWN = 30;

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Cache-Control: no-store');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$action = $_GET['action'] ?? ($_SERVER['REQUEST_METHOD'] === 'POST' ? 'result' : '');

try {
    if ($action === 'probe') {
        handleProbe();
    } elseif ($action === 'claim') {
        handleClaim();
    } elseif ($action === 'hello') {
        handleHello();
    } elseif ($action === 'get') {
        $name = displayName($_GET['name'] ?? '');
        if ($name === null) respond(['error' => 'bad name'], 400);
        $player = readPlayer(nameKey($name));
        if ($player === null) respond(['error' => 'not found'], 404);
        respond(['player' => publicPlayer($player, true)]);
    } elseif ($action === 'result') {
        handleResult();
    } elseif ($action === 'ladder') {
        handleLadder();
    } elseif ($action === 'avatar') {
        handleAvatar();
    } else {
        respond(['error' => 'bad action'], 400);
    }
} catch (DbBusy $e) {
    if ($action === 'claim' || $action === 'avatar') respond(['ok' => false, 'error' => 'lock failed']);
    if ($action === 'result') respond(['ok' => false, 'error' => 'lock failed', 'rated' => false]);
    respond(['error' => 'server error'], 500);
} catch (DbUnavailable $e) {
    respond(['error' => 'database unavailable'], 500);
} catch (Throwable $e) {
    respond(['error' => 'server error'], 500);
}

// ---------------------------------------------------------------------------

/**
 * Per-IP cooldown gate for brand-new account creation (see
 * ACCOUNT_CREATE_COOLDOWN's own doc comment). Call inside dbWrite().
 */
function accountCreateAllowed(PDO $db): bool {
    $ip = $_SERVER['REMOTE_ADDR'] ?? '?';
    $now = time();
    $last = (int) dbQuery($db, 'SELECT created_at FROM account_creations WHERE ip = ?', [$ip])->fetchColumn();
    if ($now - $last < ACCOUNT_CREATE_COOLDOWN) return false;
    dbQuery($db, 'DELETE FROM account_creations WHERE created_at <= ?', [$now - 3600]);
    dbQuery($db, 'INSERT OR REPLACE INTO account_creations VALUES (?, ?)', [$ip, $now]);
    return true;
}

/** @return array{0:array,1:int} the answer for an address that creates accounts too fast */
function tooManyAccounts(): array {
    return [['error' => 'too many new accounts from this address, try again shortly'], 429];
}

function respond(array $data, int $code = 200): void {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function displayName(string $raw): ?string {
    // same cleaning as validatePlayerName() in src/game/player.ts
    $raw = strip_tags($raw);
    if (!mb_check_encoding($raw, 'UTF-8')) return null;
    $raw = preg_replace('/[\p{Cc}\x{200B}\x{200C}\x{200E}\x{200F}\x{202A}-\x{202E}\x{2066}-\x{2069}\x{FEFF}]/u', '', $raw) ?? '';
    $raw = trim(preg_replace('/\s+/u', ' ', $raw) ?? '');
    if ($raw === '' || mb_strlen($raw, 'UTF-8') > MAX_NAME) return null;
    return $raw;
}

/** same as roomCodeFromName() in src/game/player.ts: the ASCII letters when there are two, else u + a hash of the name */
function nameKey(string $name): string {
    $lower = mb_strtolower(trim($name), 'UTF-8');
    $ascii = preg_replace('/[^a-z0-9_-]/', '', $lower) ?? '';
    return strlen($ascii) >= 2 ? $ascii : 'u' . hash('fnv1a64', $lower);
}

function defaultPlayer(string $name): array {
    $now = time();
    return [
        'track' => TRACK,
        'id' => 'open:' . nameKey($name),
        'name' => $name,
        'nameKey' => nameKey($name),
        'mmr' => DEFAULT_MMR,
        'peakMmr' => DEFAULT_MMR,
        'wins' => 0,
        'losses' => 0,
        'draws' => 0,
        'games' => 0,
        'mpGames' => 0,
        'gamesAi' => 0,
        'games1v1' => 0,
        'games2v2' => 0,
        'createdAt' => $now,
        'updatedAt' => $now,
    ];
}

function playerHasPassword(array $p): bool {
    return !empty($p['passwordHash']) && is_string($p['passwordHash']);
}

/**
 * @param bool $withAvatar Include full data-URL avatar (hello / claim / get / avatar).
 *                         Ladder and match results stay slim.
 */
function publicPlayer(array $p, bool $withAvatar = false): array {
    $out = [
        'track' => $p['track'] ?? TRACK,
        'id' => $p['id'] ?? ('open:' . ($p['nameKey'] ?? '')),
        'name' => $p['name'] ?? '',
        'mmr' => (int)($p['mmr'] ?? DEFAULT_MMR),
        'peakMmr' => (int)($p['peakMmr'] ?? $p['mmr'] ?? DEFAULT_MMR),
        'wins' => (int)($p['wins'] ?? 0),
        'losses' => (int)($p['losses'] ?? 0),
        'draws' => (int)($p['draws'] ?? 0),
        'games' => (int)($p['games'] ?? 0),
        'mpGames' => (int)($p['mpGames'] ?? 0),
        'gamesAi' => (int)($p['gamesAi'] ?? max(0, (int)($p['games'] ?? 0) - (int)($p['mpGames'] ?? 0))),
        'games1v1' => (int)($p['games1v1'] ?? ($p['mpGames'] ?? 0)),
        'games2v2' => (int)($p['games2v2'] ?? 0),
        'hasPassword' => playerHasPassword($p),
        'hasAvatar' => !empty($p['avatar']) && is_string($p['avatar']),
    ];
    if ($withAvatar) {
        $out['avatar'] = $out['hasAvatar'] ? $p['avatar'] : null;
    }
    return $out;
}

/** @return string|null Valid data URL, empty string to clear, or null if invalid. */
function readAvatarPayload($raw): ?string {
    if ($raw === null) return '';
    if (!is_string($raw)) return null;
    if ($raw === '') return '';
    if (strlen($raw) > MAX_AVATAR_CHARS) return null;
    if (!preg_match('#^data:image/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=\s]+$#', $raw)) {
        return null;
    }
    return $raw;
}

function readPassword(?string $raw): ?string {
    if ($raw === null) return null;
    if ($raw === '') return '';
    $len = strlen($raw);
    if ($len < MIN_PASSWORD || $len > MAX_PASSWORD) return null;
    return $raw;
}

function readPlayer(string $key): ?array {
    $row = dbQuery(db(), 'SELECT name_key AS nameKey, name, mmr, peak_mmr AS peakMmr, wins, losses, draws, games,
        mp_games AS mpGames, games_ai AS gamesAi, games_1v1 AS games1v1, games_2v2 AS games2v2,
        password_hash AS passwordHash, avatar, created_at AS createdAt, updated_at AS updatedAt
        FROM players WHERE name_key = ?', [$key])->fetch();
    return $row ?: null;
}

function savePlayer(array $p): void {
    dbQuery(db(), 'INSERT INTO players VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (name_key) DO UPDATE SET name = excluded.name, mmr = excluded.mmr, peak_mmr = excluded.peak_mmr,
        wins = excluded.wins, losses = excluded.losses, draws = excluded.draws, games = excluded.games,
        mp_games = excluded.mp_games, games_ai = excluded.games_ai, games_1v1 = excluded.games_1v1,
        games_2v2 = excluded.games_2v2, password_hash = excluded.password_hash, avatar = excluded.avatar,
        updated_at = excluded.updated_at', [
        $p['nameKey'], $p['name'], (int) $p['mmr'], (int) $p['peakMmr'], (int) $p['wins'], (int) $p['losses'],
        (int) $p['draws'], (int) $p['games'], (int) $p['mpGames'], (int) $p['gamesAi'], (int) $p['games1v1'],
        (int) $p['games2v2'], $p['passwordHash'] ?? null, $p['avatar'] ?? null, (int) $p['createdAt'], (int) $p['updatedAt'],
    ]);
}

/** The player must be saved already (foreign key). */
function issueSession(string $nameKey): string {
    $token = bin2hex(random_bytes(24));
    dbQuery(db(), 'DELETE FROM sessions WHERE expires_at < ?', [time()]);
    dbQuery(db(), 'INSERT INTO sessions VALUES (?, ?, ?)', [hash('sha256', $token), $nameKey, time() + SESSION_TTL]);
    return $token;
}

function validateSession(?string $token, string $nameKey): bool {
    if ($token === null || $token === '' || !preg_match('/^[a-f0-9]{32,128}$/', $token)) {
        return false;
    }
    return (bool) dbQuery(
        db(),
        'SELECT 1 FROM sessions WHERE token_hash = ? AND name_key = ? AND expires_at >= ?',
        [hash('sha256', $token), $nameKey, time()]
    )->fetchColumn();
}

function handleProbe(): void {
    $name = displayName($_GET['name'] ?? '');
    if ($name === null) respond(['error' => 'bad name'], 400);
    $player = readPlayer(nameKey($name));
    if ($player === null) {
        respond(['exists' => false, 'hasPassword' => false]);
    }
    respond([
        'exists' => true,
        'hasPassword' => playerHasPassword($player),
        'name' => $player['name'] ?? $name,
    ]);
}

function handleHello(): void {
    $name = displayName($_GET['name'] ?? '');
    if ($name === null) respond(['error' => 'bad name'], 400);
    $token = isset($_GET['token']) ? (string)$_GET['token'] : '';
    $key = nameKey($name);

    respond(...dbWrite(db(), static function (PDO $db) use ($name, $token, $key): array {
        $player = readPlayer($key);

        if ($player === null) {
            if (!accountCreateAllowed($db)) return tooManyAccounts();
            $player = defaultPlayer($name);
            savePlayer($player);
            $newToken = issueSession($key);
            return [['ok' => true, 'created' => true, 'player' => publicPlayer($player, true), 'token' => $newToken], 200];
        }

        if (playerHasPassword($player)) {
            if (!validateSession($token, $key)) {
                return [['ok' => false, 'needsPassword' => true, 'player' => null], 200];
            }
            // refresh display casing
            if ($player['name'] !== $name) {
                $player['name'] = $name;
                $player['updatedAt'] = time();
                savePlayer($player);
            }
            return [['ok' => true, 'player' => publicPlayer($player, true), 'token' => $token], 200];
        }

        if ($player['name'] !== $name) {
            $player['name'] = $name;
            $player['updatedAt'] = time();
            savePlayer($player);
        }
        $newToken = $token !== '' && validateSession($token, $key) ? $token : issueSession($key);
        return [['ok' => true, 'player' => publicPlayer($player, true), 'token' => $newToken], 200];
    }));
}

function handleClaim(): void {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        respond(['error' => 'POST required'], 405);
    }
    $raw = file_get_contents('php://input');
    $data = $raw ? json_decode($raw, true) : null;
    if (!is_array($data)) respond(['error' => 'bad json'], 400);

    $name = displayName((string)($data['name'] ?? ''));
    if ($name === null) respond(['error' => 'bad name'], 400);

    $password = array_key_exists('password', $data) ? readPassword(is_string($data['password']) ? $data['password'] : null) : null;
    if (array_key_exists('password', $data) && $data['password'] !== null && $data['password'] !== '' && $password === null) {
        respond(['error' => 'bad password', 'hint' => 'Password must be ' . MIN_PASSWORD . '–' . MAX_PASSWORD . ' characters'], 400);
    }

    $setPassword = array_key_exists('setPassword', $data)
        ? readPassword(is_string($data['setPassword']) ? $data['setPassword'] : null)
        : null;
    if (array_key_exists('setPassword', $data) && $data['setPassword'] !== null && $data['setPassword'] !== '' && $setPassword === null) {
        respond(['error' => 'bad password', 'hint' => 'Password must be ' . MIN_PASSWORD . '–' . MAX_PASSWORD . ' characters'], 400);
    }

    $tokenIn = isset($data['token']) && is_string($data['token']) ? $data['token'] : '';
    $key = nameKey($name);

    // bcrypt is slow on purpose: done before the write lock, which every request shares
    $newHash = $setPassword !== null && $setPassword !== '' ? password_hash($setPassword, PASSWORD_DEFAULT) : null;
    $seen = readPlayer($key);
    $checkedHash = $seen !== null && playerHasPassword($seen) && $password !== null && $password !== '' ? $seen['passwordHash'] : null;
    $checkedOk = $checkedHash !== null && password_verify($password, $checkedHash);

    respond(...dbWrite(db(), static function (PDO $db) use ($name, $key, $tokenIn, $password, $newHash, $checkedHash, $checkedOk): array {
        $player = readPlayer($key);

        if ($player === null) {
            if (!accountCreateAllowed($db)) return tooManyAccounts();
            $player = defaultPlayer($name);
            if ($newHash !== null) $player['passwordHash'] = $newHash;
            savePlayer($player);
            $tok = issueSession($key);
            return [['ok' => true, 'created' => true, 'player' => publicPlayer($player, true), 'token' => $tok], 200];
        }

        // existing profile
        if (playerHasPassword($player)) {
            if (validateSession($tokenIn, $key)) {
                $player['name'] = $name;
                $player['updatedAt'] = time();
                savePlayer($player);
                return [['ok' => true, 'player' => publicPlayer($player, true), 'token' => $tokenIn], 200];
            }
            if ($password === null || $password === '') {
                return [['ok' => false, 'needsPassword' => true], 200];
            }
            $ok = $player['passwordHash'] === $checkedHash ? $checkedOk : password_verify($password, $player['passwordHash']);
            if (!$ok) {
                return [['ok' => false, 'wrongPassword' => true], 200];
            }
            $player['name'] = $name;
            $player['updatedAt'] = time();
            savePlayer($player);
            $tok = issueSession($key);
            return [['ok' => true, 'player' => publicPlayer($player, true), 'token' => $tok], 200];
        }

        // unprotected existing — optional setPassword
        if ($newHash !== null) $player['passwordHash'] = $newHash;
        $player['name'] = $name;
        $player['updatedAt'] = time();
        savePlayer($player);
        $tok = issueSession($key);
        return [['ok' => true, 'created' => false, 'player' => publicPlayer($player, true), 'token' => $tok], 200];
    }));
}

function handleAvatar(): void {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        respond(['error' => 'POST required'], 405);
    }
    $raw = file_get_contents('php://input');
    $data = $raw ? json_decode($raw, true) : null;
    if (!is_array($data)) respond(['error' => 'bad json'], 400);

    $name = displayName((string)($data['name'] ?? ''));
    if ($name === null) respond(['error' => 'bad name'], 400);

    $avatar = readAvatarPayload($data['avatar'] ?? null);
    if ($avatar === null) {
        respond(['error' => 'bad avatar', 'hint' => 'Use a webp/jpeg/png data URL under ' . MAX_AVATAR_CHARS . ' chars'], 400);
    }

    $tokenIn = isset($data['token']) && is_string($data['token']) ? $data['token'] : '';
    $key = nameKey($name);

    respond(...dbWrite(db(), static function (PDO $db) use ($name, $key, $tokenIn, $avatar): array {
        $player = readPlayer($key);
        if ($player === null) {
            // this is the demonstrated exploit shape: a fresh, never-seen name
            // with no auth needed at all, paired with up to a ~200KB avatar
            // payload every single call — the account-creation rate limit
            // applies here same as hello/claim.
            if (!accountCreateAllowed($db)) return tooManyAccounts();
            $player = defaultPlayer($name);
        }

        if (playerHasPassword($player) && !validateSession($tokenIn, $key)) {
            return [['ok' => false, 'needsPassword' => true], 200];
        }

        if ($avatar === '') {
            unset($player['avatar']);
        } else {
            $player['avatar'] = $avatar;
        }
        $player['name'] = $name;
        $player['updatedAt'] = time();
        savePlayer($player);

        $tok = null;
        if ($tokenIn !== '' && validateSession($tokenIn, $key)) {
            $tok = $tokenIn;
        } elseif (!playerHasPassword($player)) {
            $tok = issueSession($key);
        }
        return [['ok' => true, 'player' => publicPlayer($player, true), 'token' => $tok], 200];
    }));
}

function eloExpected(float $a, float $b): float {
    return 1.0 / (1.0 + pow(10.0, ($b - $a) / 400.0));
}

/** @return array{0:int,1:int} */
function eloApply(int $ra, int $rb, float $scoreA): array {
    $ea = eloExpected($ra, $rb);
    $eb = eloExpected($rb, $ra);
    $na = (int)round($ra + ELO_K * ($scoreA - $ea));
    $nb = (int)round($rb + ELO_K * ((1.0 - $scoreA) - $eb));
    return [max(0, $na), max(0, $nb)];
}

function requireLocalAuth(array $player, ?string $token): bool {
    if (!playerHasPassword($player)) return true;
    $key = $player['nameKey'] ?? nameKey($player['name'] ?? '');
    return validateSession($token, $key);
}

function handleResult(): void {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        respond(['error' => 'POST required'], 405);
    }
    $raw = file_get_contents('php://input');
    $data = $raw ? json_decode($raw, true) : null;
    if (!is_array($data)) respond(['error' => 'bad json'], 400);

    $matchId = preg_replace('/[^a-f0-9]/', '', strtolower((string)($data['matchId'] ?? ''))) ?? '';
    if (strlen($matchId) < 16 || strlen($matchId) > 64) {
        $matchId = substr(hash('sha256', $raw), 0, 32);
    }

    $token = isset($data['token']) && is_string($data['token']) ? $data['token'] : '';

    // one transaction: the same match sent twice at once is counted once
    respond(...dbWrite(db(), static fn(PDO $db): array => applyResult($db, $data, $matchId, $token)));
}

/** @return array{0:array,1:int} */
function applyResult(PDO $db, array $data, string $matchId, string $token): array {
    if (dbQuery($db, 'SELECT 1 FROM results WHERE match_id = ?', [$matchId])->fetchColumn()) {
        $localName = displayName((string)(($data['names']['local'] ?? '') ?: ''));
        $player = $localName ? readPlayer(nameKey($localName)) : null;
        return [[
            'ok' => true,
            'duplicate' => true,
            'player' => $player ? publicPlayer($player) : null,
            'opponent' => null,
        ], 200];
    }

    $mode = (string)($data['mode'] ?? 'unknown');
    $result = (string)($data['result'] ?? '');
    $localName = displayName((string)(($data['names']['local'] ?? '') ?: ''));
    $oppName = displayName((string)(($data['names']['opponent'] ?? '') ?: ''));
    if ($localName === null) return [['error' => 'bad names'], 400];

    $localKey = nameKey($localName);

    // AI / unknown
    if ($mode !== 'mp' || $oppName === null || !in_array($result, ['victory', 'defeat', 'draw'], true)) {
        $localPlayer = readPlayer($localKey);
        $isNew = $localPlayer === null;
        if ($isNew) {
            $localPlayer = defaultPlayer($localName);
        }
        if (!requireLocalAuth($localPlayer, $token)) {
            return [['ok' => false, 'error' => 'auth', 'needsPassword' => true, 'rated' => false], 200];
        }
        if ($mode === 'ai' && in_array($result, ['victory', 'defeat', 'draw'], true)) {
            $localPlayer = bumpUnratedStats($localPlayer, $result, 'gamesAi');
            savePlayer($localPlayer);
        } elseif ($mode === '2v2' && in_array($result, ['victory', 'defeat', 'draw'], true)) {
            $localPlayer = bumpUnratedStats($localPlayer, $result, 'games2v2');
            savePlayer($localPlayer);
        } elseif ($isNew) {
            savePlayer($localPlayer);
        }
        dbQuery($db, 'INSERT INTO results (match_id, mode, ts) VALUES (?, ?, ?)', [$matchId, $mode, time()]);
        return [[
            'ok' => true,
            'duplicate' => false,
            'player' => publicPlayer($localPlayer),
            'opponent' => null,
            'rated' => false,
        ], 200];
    }

    $keyA = $localKey;
    $keyB = nameKey($oppName);
    if ($keyA === $keyB) {
        return [['error' => 'same players'], 400];
    }

    // a profile unknown so far is created under its key
    $load = static fn(string $key): array => readPlayer($key) ?? ['nameKey' => $key] + defaultPlayer($key);
    $a = $load($keyA);
    $b = $load($keyB);

    if (!requireLocalAuth($a, $token)) {
        return [['ok' => false, 'error' => 'auth', 'needsPassword' => true, 'rated' => false], 200];
    }
    $a['name'] = $localName;
    $b['name'] = $oppName;

    $scoreA = $result === 'victory' ? 1.0 : ($result === 'defeat' ? 0.0 : 0.5);
    [$newA, $newB] = eloApply((int)$a['mmr'], (int)$b['mmr'], $scoreA);

    $a['mmr'] = $newA;
    $b['mmr'] = $newB;
    $a['peakMmr'] = max((int)($a['peakMmr'] ?? 0), $newA);
    $b['peakMmr'] = max((int)($b['peakMmr'] ?? 0), $newB);
    $a['mpGames'] = (int)($a['mpGames'] ?? 0) + 1;
    $b['mpGames'] = (int)($b['mpGames'] ?? 0) + 1;
    $a['games1v1'] = (int)($a['games1v1'] ?? 0) + 1;
    $b['games1v1'] = (int)($b['games1v1'] ?? 0) + 1;
    $a['games'] = (int)($a['games'] ?? 0) + 1;
    $b['games'] = (int)($b['games'] ?? 0) + 1;
    if ($result === 'victory') {
        $a['wins'] = (int)($a['wins'] ?? 0) + 1;
        $b['losses'] = (int)($b['losses'] ?? 0) + 1;
    } elseif ($result === 'defeat') {
        $a['losses'] = (int)($a['losses'] ?? 0) + 1;
        $b['wins'] = (int)($b['wins'] ?? 0) + 1;
    } else {
        $a['draws'] = (int)($a['draws'] ?? 0) + 1;
        $b['draws'] = (int)($b['draws'] ?? 0) + 1;
    }
    $now = time();
    $a['updatedAt'] = $now;
    $b['updatedAt'] = $now;

    savePlayer($a);
    savePlayer($b);
    dbQuery($db, 'INSERT INTO results VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [$matchId, 'mp', $result, $localName, $oppName, $newA, $newB, $now]);

    return [[
        'ok' => true,
        'duplicate' => false,
        'rated' => true,
        'player' => publicPlayer($a),
        'opponent' => publicPlayer($b),
    ], 200];
}

function bumpUnratedStats(array $p, string $result, string $counter): array {
    $p['games'] = (int)($p['games'] ?? 0) + 1;
    $p[$counter] = (int)($p[$counter] ?? 0) + 1;
    if ($result === 'victory') $p['wins'] = (int)($p['wins'] ?? 0) + 1;
    elseif ($result === 'defeat') $p['losses'] = (int)($p['losses'] ?? 0) + 1;
    else $p['draws'] = (int)($p['draws'] ?? 0) + 1;
    $p['updatedAt'] = time();
    return $p;
}

function handleLadder(): void {
    $limit = (int)($_GET['limit'] ?? 50);
    if ($limit < 1) $limit = 50;
    if ($limit > MAX_LADDER) $limit = MAX_LADDER;

    $rows = dbQuery(db(), 'SELECT name, mmr, wins, losses, mp_games AS games FROM players
        WHERE mp_games > 0 ORDER BY mmr DESC, wins DESC, name_key LIMIT ?', [$limit])->fetchAll();
    respond(['ladder' => $rows, 'track' => TRACK]);
}
