<?php
/**
 * The SQLite file behind player.php and matchmaking.php (PDO, one file).
 *
 * Default: players/melodan.sqlite, a folder denied to browsers and left alone by
 * the deploy. MELODAN_DB may name another file, best outside the web root.
 * The first request creates the tables and imports the older JSON profiles,
 * sessions and results once; the JSON files are only read, never changed.
 */

const DB_VERSION = 1;
const DB_BUSY_MS = 10000;

// a warning printed into the answer would break the JSON and show server paths
ini_set('display_errors', '0');

/** No usable database: no pdo_sqlite, or the file cannot be opened or created. */
class DbUnavailable extends RuntimeException {}
/** Another request kept the write lock for longer than DB_BUSY_MS. */
class DbBusy extends RuntimeException {}

/** Apache: keeps the database, and the room list of older versions, away from browsers. */
function protectData(): void {
    $deny = __DIR__ . '/.htaccess';
    if (!is_file($deny)) {
        @file_put_contents($deny, "<FilesMatch \"(^mechili-rooms\\.json|\\.sqlite(-wal|-shm|-journal)?)$\">\n    Require all denied\n</FilesMatch>\n");
    }
    $players = __DIR__ . '/players';
    if (!is_dir($players)) @mkdir($players, 0755, true);
    if (!is_file($players . '/.htaccess')) @file_put_contents($players . '/.htaccess', "Require all denied\n");
}

function db(): PDO {
    static $db = null;
    if ($db !== null) return $db;
    protectData();
    if (!class_exists('PDO') || !in_array('sqlite', PDO::getAvailableDrivers(), true)) {
        throw new DbUnavailable('pdo_sqlite missing');
    }
    $path = getenv('MELODAN_DB') ?: __DIR__ . '/players/melodan.sqlite';
    if (!is_dir(dirname($path))) @mkdir(dirname($path), 0750, true);
    try {
        $open = new PDO('sqlite:' . $path, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            // closing the last connection flushes the whole log to disk: keep it for the next request
            PDO::ATTR_PERSISTENT => true,
        ]);
        $open->exec('PRAGMA busy_timeout = ' . DB_BUSY_MS);
        $open->exec('PRAGMA foreign_keys = ON');
        $open->exec('PRAGMA synchronous = NORMAL');
        dbMigrate($open);
    } catch (PDOException $e) {
        error_log('database: ' . $e->getMessage());
        throw new DbUnavailable('cannot open the database');
    }
    return $db = $open;
}

/** Prepared statement, every value bound with its type. */
function dbQuery(PDO $db, string $sql, array $values = []): PDOStatement {
    $statement = $db->prepare($sql);
    foreach (array_values($values) as $i => $value) {
        $type = $value === null ? PDO::PARAM_NULL : (is_int($value) ? PDO::PARAM_INT : PDO::PARAM_STR);
        $statement->bindValue($i + 1, $value, $type);
    }
    $statement->execute();
    return $statement;
}

/** Runs $work alone among writers (read, then write) and returns its result. */
function dbWrite(PDO $db, callable $work): mixed {
    try {
        $db->exec('BEGIN IMMEDIATE');
    } catch (PDOException $e) {
        throw new DbBusy('write lock');
    }
    // the connection outlives the request: a fatal error must not leave it holding the lock
    static $guarded = false;
    static $open = null;
    if (!$guarded) {
        register_shutdown_function(static function () use (&$open): void {
            if ($open !== null) dbRollback($open);
        });
        $guarded = true;
    }
    $open = $db;
    try {
        $result = $work($db);
        $db->exec('COMMIT');
        return $result;
    } catch (Throwable $e) {
        dbRollback($db);
        throw $e;
    } finally {
        $open = null;
    }
}

function dbRollback(PDO $db): void {
    try {
        $db->exec('ROLLBACK');
    } catch (PDOException) {
        // SQLite has already rolled back
    }
}

function dbVersion(PDO $db): int {
    return (int) $db->query('PRAGMA user_version')->fetchColumn();
}

function dbMigrate(PDO $db): void {
    if (dbVersion($db) >= DB_VERSION) return;
    // cannot change inside a transaction, and does not wait for busy_timeout
    for ($try = 0; $try < 100; $try++) {
        try {
            $db->query('PRAGMA journal_mode = WAL')->fetchAll();
            break;
        } catch (PDOException $e) {
            usleep(50000);
        }
    }
    set_time_limit(0);
    ignore_user_abort(true);
    // tables, import and version number all at once, or nothing
    dbWrite($db, static function (PDO $db): void {
        if (dbVersion($db) < 1) {
            dbCreateTables($db);
            importJson($db, __DIR__ . '/players');
            $db->exec('PRAGMA user_version = 1');
        }
    });
}

function dbCreateTables(PDO $db): void {
    $db->exec(<<<'SQL'
        CREATE TABLE players (
            name_key TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            mmr INTEGER NOT NULL,
            peak_mmr INTEGER NOT NULL,
            wins INTEGER NOT NULL,
            losses INTEGER NOT NULL,
            draws INTEGER NOT NULL,
            games INTEGER NOT NULL,
            mp_games INTEGER NOT NULL,
            games_ai INTEGER NOT NULL,
            games_1v1 INTEGER NOT NULL,
            games_2v2 INTEGER NOT NULL,
            password_hash TEXT,
            avatar TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX players_ladder ON players (mmr DESC, wins DESC, name_key) WHERE mp_games > 0;
        CREATE TABLE sessions (
            token_hash TEXT PRIMARY KEY,
            name_key TEXT NOT NULL REFERENCES players (name_key) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL
        );
        CREATE INDEX sessions_player ON sessions (name_key);
        CREATE INDEX sessions_expiry ON sessions (expires_at);
        CREATE TABLE results (
            match_id TEXT PRIMARY KEY,
            mode TEXT NOT NULL,
            result TEXT,
            local_name TEXT,
            opponent_name TEXT,
            local_mmr INTEGER,
            opponent_mmr INTEGER,
            ts INTEGER NOT NULL
        );
        CREATE TABLE account_creations (ip TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
        -- seq keeps the order of registration: the oldest waiting peer is paired first
        CREATE TABLE rooms (
            seq INTEGER PRIMARY KEY,
            peer TEXT NOT NULL UNIQUE,
            kind TEXT NOT NULL,
            name TEXT,
            mode TEXT,
            token TEXT,
            roster TEXT,
            round INTEGER,
            data TEXT,
            ts INTEGER NOT NULL
        );
        CREATE INDEX rooms_age ON rooms (ts);
        SQL);
}

/** @return iterable<string, array> file name without .json => content; broken files are skipped */
function jsonFiles(string $pattern): iterable {
    foreach (glob($pattern) ?: [] as $file) {
        $raw = @file_get_contents($file);
        $data = $raw ? json_decode($raw, true) : null;
        if (is_array($data)) yield basename($file, '.json') => $data;
    }
}

/** The files of the JSON storage, into empty tables. Rooms live seconds: not imported. */
function importJson(PDO $db, string $dir): void {
    foreach (jsonFiles($dir . '/open/*/*.json') as $key => $p) {
        $mmr = (int) ($p['mmr'] ?? 1000);
        $games = (int) ($p['games'] ?? 0);
        $mpGames = (int) ($p['mpGames'] ?? 0);
        $hash = $p['passwordHash'] ?? null;
        $avatar = $p['avatar'] ?? null;
        dbQuery($db, 'INSERT OR IGNORE INTO players VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
            (string) $key,
            (string) ($p['name'] ?? $key),
            $mmr,
            (int) ($p['peakMmr'] ?? $mmr),
            (int) ($p['wins'] ?? 0),
            (int) ($p['losses'] ?? 0),
            (int) ($p['draws'] ?? 0),
            $games,
            $mpGames,
            (int) ($p['gamesAi'] ?? max(0, $games - $mpGames)),
            (int) ($p['games1v1'] ?? $mpGames),
            (int) ($p['games2v2'] ?? 0),
            is_string($hash) && $hash !== '' ? $hash : null,
            is_string($avatar) && $avatar !== '' ? $avatar : null,
            (int) ($p['createdAt'] ?? time()),
            (int) ($p['updatedAt'] ?? time()),
        ]);
    }
    foreach (jsonFiles($dir . '/sessions/*.json') as $hash => $s) {
        $key = (string) ($s['nameKey'] ?? '');
        $expires = (int) ($s['exp'] ?? 0);
        if ($expires < time()) continue;
        dbQuery($db, 'INSERT OR IGNORE INTO sessions SELECT ?, name_key, ? FROM players WHERE name_key = ?', [(string) $hash, $expires, $key]);
    }
    foreach (jsonFiles($dir . '/results/*.json') as $id => $r) {
        dbQuery($db, 'INSERT OR IGNORE INTO results VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
            (string) $id,
            (string) ($r['mode'] ?? 'unknown'),
            isset($r['result']) ? (string) $r['result'] : null,
            isset($r['names']['local']) ? (string) $r['names']['local'] : null,
            isset($r['names']['opponent']) ? (string) $r['names']['opponent'] : null,
            isset($r['mmr']['local']) ? (int) $r['mmr']['local'] : null,
            isset($r['mmr']['opponent']) ? (int) $r['mmr']['opponent'] : null,
            (int) ($r['ts'] ?? time()),
        ]);
    }
}
