-- Keep only public metadata; Wi-Fi and broker passwords never enter SQLite.
CREATE TABLE IF NOT EXISTS builds (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    node_id TEXT NOT NULL REFERENCES nodes(id),
    board TEXT NOT NULL,
    request_kind TEXT NOT NULL CHECK(request_kind IN ('PROVISION','REBUILD')),
    status TEXT NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','BUILDING','READY','FAILED')),
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    error_message TEXT
);
CREATE INDEX IF NOT EXISTS builds_node ON builds(node_id);
CREATE INDEX IF NOT EXISTS builds_running ON builds(created_at) WHERE status = 'BUILDING';
