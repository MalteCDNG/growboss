CREATE TABLE IF NOT EXISTS profiles (
    key TEXT PRIMARY KEY, definition TEXT NOT NULL, archived_at INTEGER
);
CREATE TABLE IF NOT EXISTS nodes (
    id TEXT PRIMARY KEY, node_key TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
    firmware_version TEXT, last_seen_at INTEGER, status TEXT NOT NULL DEFAULT 'UNKNOWN',
    capabilities TEXT NOT NULL DEFAULT '[]', board TEXT, hardware TEXT, uptime INTEGER, archived_at INTEGER
);
CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, node_id TEXT NOT NULL REFERENCES nodes(id), device_key TEXT NOT NULL,
    type TEXT NOT NULL, category TEXT NOT NULL, name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, metadata TEXT NOT NULL DEFAULT '{}', UNIQUE(node_id,device_key)
);
CREATE TABLE IF NOT EXISTS plants (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, species TEXT NOT NULL, profile_key TEXT NOT NULL REFERENCES profiles(key),
    node_id TEXT UNIQUE REFERENCES nodes(id), archived_at INTEGER
);
CREATE TABLE IF NOT EXISTS readings (
    id TEXT NOT NULL, timestamp INTEGER NOT NULL, node_id TEXT NOT NULL REFERENCES nodes(id),
    device_id TEXT NOT NULL REFERENCES devices(id), measurement TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL,
    UNIQUE(node_id,device_id,measurement,timestamp)
);
CREATE INDEX IF NOT EXISTS reading_by_kind ON readings(node_id,measurement,timestamp DESC);
CREATE INDEX IF NOT EXISTS reading_by_time ON readings(node_id,timestamp DESC);
CREATE TABLE IF NOT EXISTS setup (id INTEGER PRIMARY KEY, completed_at INTEGER NOT NULL);
