-- Derived lookup keys for normalized headword matching.
ALTER TABLE dictionary_sources ADD COLUMN case_insensitive INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dictionary_sources ADD COLUMN lookup_version INTEGER NOT NULL DEFAULT 0;

ALTER TABLE dictionary_entries ADD COLUMN folded_key BLOB;

CREATE INDEX dictionary_entries_folded_key
    ON dictionary_entries (source_id, folded_key, position);
