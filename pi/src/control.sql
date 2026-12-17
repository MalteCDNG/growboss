CREATE TABLE IF NOT EXISTS irrigation (
    id TEXT PRIMARY KEY,
    command_id TEXT NOT NULL UNIQUE,
    plant_id TEXT NOT NULL REFERENCES plants(id),
    node_id TEXT NOT NULL REFERENCES nodes(id),
    requested_ml INTEGER NOT NULL CHECK(requested_ml BETWEEN 1 AND 1000),
    actual_ml REAL,
    source TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING','SENT','FAILED','COMPLETED','TIMED_OUT')),
    started_at INTEGER NOT NULL,
    sent_at INTEGER,
    completed_at INTEGER,
    error_message TEXT,
    max_duration_seconds INTEGER NOT NULL CHECK(max_duration_seconds BETWEEN 1 AND 120),
    expires_at INTEGER NOT NULL,
    rule_id TEXT
);
CREATE INDEX IF NOT EXISTS irrigation_node ON irrigation(node_id, started_at DESC);
CREATE INDEX IF NOT EXISTS irrigation_plant ON irrigation(plant_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_per_node
    ON irrigation(node_id) WHERE status IN ('PENDING','SENT');

CREATE TABLE IF NOT EXISTS lights (
    node_id TEXT PRIMARY KEY REFERENCES nodes(id),
    is_on INTEGER NOT NULL,
    brightness_percent INTEGER NOT NULL CHECK(brightness_percent BETWEEN 0 AND 100),
    command_id TEXT,
    confirmed_at INTEGER,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,
    plant_id TEXT UNIQUE NOT NULL REFERENCES plants(id),
    enabled INTEGER NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    brightness_percent INTEGER NOT NULL CHECK(brightness_percent BETWEEN 0 AND 100),
    timezone TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rules (
    id TEXT PRIMARY KEY,
    plant_id TEXT NOT NULL REFERENCES plants(id),
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    threshold REAL NOT NULL CHECK(threshold BETWEEN 0 AND 100),
    amount_ml INTEGER NOT NULL CHECK(amount_ml BETWEEN 1 AND 1000),
    cooldown_seconds INTEGER NOT NULL CHECK(cooldown_seconds BETWEEN 1 AND 604800),
    last_triggered_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rules_plant ON rules(plant_id, created_at);
CREATE TABLE IF NOT EXISTS audit (
    id TEXT PRIMARY KEY,
    timestamp INTEGER NOT NULL,
    module TEXT NOT NULL,
    event TEXT NOT NULL,
    plant_id TEXT REFERENCES plants(id),
    node_id TEXT REFERENCES nodes(id),
    command_id TEXT,
    rule_id TEXT,
    details TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS audit_plant ON audit(plant_id, timestamp DESC);
