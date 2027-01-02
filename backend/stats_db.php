<?php
/**
 * SQLite index over the match files of stats.php (PDO, one file: stats/index.sqlite).
 *
 * The files stay the records, the index only holds what is listed and filtered
 * by: it can be deleted at any time (index.sqlite*) and is rebuilt from the
 * files by the next request. MELODAN_STATS_DB may name another file.
 *
 * stats.php updates it after every file it writes. Whatever else changes the
 * folder (a crash between file and index, a file added or removed by hand) is
 * caught up by syncIndex(), at most once per STATS_SYNC_SECONDS.
 */

require_once __DIR__ . '/db.php';

const STATS_SYNC_SECONDS = 60;

function statsDb(): PDO {
    static $db = null;
    if ($db !== null) return $db;
    if (!class_exists('PDO') || !in_array('sqlite', PDO::getAvailableDrivers(), true)) {
        throw new DbUnavailable('pdo_sqlite missing');
    }
    try {
        $open = openStatsIndex(getenv('MELODAN_STATS_DB') ?: DATA_DIR . '/index.sqlite');
    } catch (PDOException $e) {
        // folder not writable or file damaged: index in memory, as slow as reading every file
        error_log('stats index: ' . $e->getMessage());
        $open = openStatsIndex(':memory:');
    }
    return $db = $open;
}

function openStatsIndex(string $path): PDO {
    $options = [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC];
    // kept open between requests as in db.php, but never across a deleted and rebuilt file
    $inode = is_file($path) ? @fileinode($path) : false;
    if ($inode !== false) $options[PDO::ATTR_PERSISTENT] = 'stats-' . $inode;
    $db = new PDO('sqlite:' . $path, null, null, $options);
    $db->exec('PRAGMA busy_timeout = ' . DB_BUSY_MS);
    $db->exec('PRAGMA synchronous = NORMAL');
    if (dbVersion($db) < 1) createStatsIndex($db);
    syncIndex($db);
    return $db;
}

function createStatsIndex(PDO $db): void {
    // cannot change inside a transaction, and does not wait for busy_timeout
    for ($try = 0; $try < 100; $try++) {
        try {
            $db->query('PRAGMA journal_mode = WAL')->fetchAll();
            break;
        } catch (PDOException $e) {
            usleep(50000);
        }
    }
    dbWrite($db, static function (PDO $db): void {
        if (dbVersion($db) >= 1) return;
        // one row per *.json file; match_key, ts and answer are NULL for a file that cannot be read
        $db->exec(<<<'SQL'
            CREATE TABLE matches (
                file TEXT PRIMARY KEY,
                mtime INTEGER NOT NULL,
                size INTEGER NOT NULL,
                bucket INTEGER NOT NULL,
                file_key TEXT NOT NULL,
                file_side TEXT,
                file_id TEXT,
                match_key TEXT,
                ts INTEGER,
                mode TEXT,
                game_version INTEGER,
                name_key TEXT,
                channel TEXT,
                answer TEXT
            ) WITHOUT ROWID;
            CREATE INDEX matches_id ON matches (file_id, file);
            CREATE INDEX matches_key ON matches (match_key, file);
            CREATE INDEX matches_file_key ON matches (file_key, file);
            CREATE INDEX matches_name ON matches (name_key, file);
            CREATE INDEX matches_mode ON matches (mode, file);
            CREATE INDEX matches_version ON matches (game_version, file);
            CREATE TABLE sync (dir_mtime INTEGER NOT NULL, checked_at INTEGER NOT NULL);
            PRAGMA user_version = 1;
            SQL);
    });
}

/** true when the folder may hold something the index does not */
function indexIsStale(PDO $db): bool {
    $last = $db->query('SELECT dir_mtime, checked_at FROM sync')->fetch();
    if (!$last) return true;
    if (time() - (int) $last['checked_at'] < STATS_SYNC_SECONDS) return false;
    return (int) @filemtime(MATCH_DIR) !== (int) $last['dir_mtime'];
}

/** Reads the files that are new or changed since they were indexed (all of them on the first run). */
function syncIndex(PDO $db): void {
    if (!indexIsStale($db)) return;
    set_time_limit(0);
    ignore_user_abort(true);
    $catchUp = static function (PDO $db): void {
        if (!indexIsStale($db)) return; // another request did it while this one waited
        clearstatcache();
        $started = time();
        $dirTime = (int) @filemtime(MATCH_DIR);
        $known = [];
        foreach ($db->query('SELECT file, mtime, size FROM matches') as $row) $known[$row['file']] = $row;
        foreach (matchFiles() as $path) {
            $name = basename($path);
            $row = $known[$name] ?? null;
            unset($known[$name]);
            if ($row && (int) $row['mtime'] === (int) @filemtime($path) && (int) $row['size'] === (int) @filesize($path)) continue;
            indexFile($db, $path);
        }
        foreach ($known as $name => $row) forgetFile($db, (string) $name);
        // a folder changed this very second may change again without a new time: look again next round
        $db->exec('DELETE FROM sync');
        dbQuery($db, 'INSERT INTO sync VALUES (?, ?)', [$dirTime < $started - 1 ? $dirTime : 0, $started]);
    };
    try {
        dbWrite($db, $catchUp);
    } catch (DbBusy $e) {
        // an index that is already built answers as it is; the first build has nothing to answer from
        if (!$db->query('SELECT 1 FROM sync')->fetch()) throw $e;
    }
}

function forgetFile(PDO $db, string $name): void {
    dbQuery($db, 'DELETE FROM matches WHERE file = ?', [$name]);
}

/** Writes the row of one file, from what is on disk. Call inside dbWrite(). */
function indexFile(PDO $db, string $path): void {
    static $statement = null, $owner = null;
    if ($owner !== $db) {
        $statement = $db->prepare('INSERT OR REPLACE INTO matches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        $owner = $db;
    }
    clearstatcache(true, $path);
    $stat = @stat($path);
    $name = basename($path);
    if ($stat === false) {
        forgetFile($db, $name);
        return;
    }
    $raw = readMatchRaw($path);
    $data = $raw === false ? null : json_decode($raw, true);
    $bare = basename($path, '.json');
    $underscore = strpos($bare, '_');
    $parts = explode('_', $bare);
    $count = count($parts);
    $row = [
        $name,
        $stat['mtime'],
        $stat['size'],
        $underscore === false ? 0 : (int) substr($bare, 0, $underscore),
        explode('_', $name)[1] ?? '',
        $count > 2 ? $parts[$count - 2] : null,
        $count > 1 ? $parts[$count - 1] : null,
    ];
    if (is_array($data)) {
        $mode = $data['mode'] ?? '';
        array_push(
            $row,
            (string) ($data['matchKey'] ?? ''),
            (int) ($data['ts'] ?? 0),
            is_string($mode) ? $mode : null,
            (int) ($data['gameVersion'] ?? 0),
            mb_strtolower((string) ($data['names']['local'] ?? '')),
            json_encode($data['channel'] ?? ''),
            json_encode(groupedRecord($data)),
        );
    } else {
        array_push($row, null, null, null, null, null, null, null);
    }
    foreach ($row as $i => $value) {
        $statement->bindValue($i + 1, $value, $value === null ? PDO::PARAM_NULL : (is_int($value) ? PDO::PARAM_INT : PDO::PARAM_STR));
    }
    $statement->execute();
}

/** After a file was written outside a transaction. A failure is left to syncIndex(). */
function reindexFile(string $path): void {
    try {
        dbWrite(statsDb(), static fn (PDO $db) => indexFile($db, $path));
    } catch (DbBusy | DbUnavailable | PDOException $e) {
        error_log('stats index: ' . $e->getMessage());
    }
}

/**
 * The records of one match by its match key (both sides), newest file first.
 * $and narrows them (SQL on matches m, its own columns with a leading +).
 * @return list<array{file: string, ts: int, answer: string}> answer: the listed record as JSON
 */
function matchRows(PDO $db, string $matchKey, string $and = '', array $values = []): array {
    $sql = 'SELECT file, ts, answer FROM matches m WHERE match_key = ?' . $and . ' ORDER BY file DESC';
    return dbQuery($db, $sql, [$matchKey, ...$values])->fetchAll();
}

/** @return list<string> absolute paths of the files named *_{id}.json or *_{side}_{id}.json, sorted */
function indexedFiles(PDO $db, string $id, string $side): array {
    $sql = 'SELECT file FROM matches WHERE file_id = ?' . ($side === '' ? '' : ' AND +file_side = ?') . ' ORDER BY file';
    $names = dbQuery($db, $sql, $side === '' ? [$id] : [$id, $side])->fetchAll(PDO::FETCH_COLUMN);
    return array_map(static fn (string $name): string => MATCH_DIR . '/' . $name, $names);
}
