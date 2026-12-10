CREATE TABLE document_translation_history (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    saved_path TEXT NOT NULL,
    source_language TEXT NOT NULL,
    target_language TEXT NOT NULL,
    billed_characters INTEGER,
    file_bytes INTEGER NOT NULL CHECK (file_bytes >= 0),
    translated_at TEXT NOT NULL
);

CREATE INDEX document_translation_history_recent
    ON document_translation_history (sequence DESC);
