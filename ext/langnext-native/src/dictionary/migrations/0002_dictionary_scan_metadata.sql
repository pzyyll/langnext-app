CREATE TABLE dictionary_scan_metadata (
    path TEXT PRIMARY KEY,
    file_identity TEXT NOT NULL,
    modified_ns INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    scan_version INTEGER NOT NULL,
    title TEXT NOT NULL,
    entries INTEGER NOT NULL,
    has_script INTEGER NOT NULL,
    cached_at INTEGER NOT NULL
);
