CREATE TABLE dictionary_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    modified_ns INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    title TEXT NOT NULL,
    entries INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('importing', 'ready', 'failed')),
    error_code TEXT,
    updated_at INTEGER NOT NULL
);

CREATE TABLE dictionary_entries (
    source_id INTEGER NOT NULL REFERENCES dictionary_sources(id) ON DELETE CASCADE,
    key BLOB NOT NULL,
    record_start INTEGER NOT NULL,
    record_end INTEGER NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (source_id, key, position)
) WITHOUT ROWID;
