//! Persistent lookup keys and record offsets for local dictionaries.

use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use mdict_analysis::Mdx;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params, params_from_iter};

use super::{FileStamp, ScanMetadata, canonical_or_original};
use crate::database;

const DATABASE_FILE: &str = "dictionaries.sqlite3";
const MIGRATIONS: &[&str] = &[
    include_str!("migrations/0001_dictionary_index.sql"),
    include_str!("migrations/0002_dictionary_scan_metadata.sql"),
];
/// Bump when a stored scan field or its probe changes.
const SCAN_METADATA_VERSION: i64 = 1;
const MAX_SCAN_METADATA_ROWS: i64 = 1024;
const END_OF_FILE: i64 = -1;

pub(crate) struct DictionaryIndex {
    db: Connection,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SourceState {
    Ready { id: i64, entries: u64 },
    Importing,
    Stale,
    Failed,
    Missing,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct RecordSpan {
    pub(crate) start: u64,
    pub(crate) end: Option<u64>,
}

impl DictionaryIndex {
    pub(crate) fn open_at(directory: &Path) -> Result<Self, String> {
        let db = database::open_file(directory, DATABASE_FILE, MIGRATIONS)?;
        let configure_failed = |_| "Could not configure the dictionary index.".to_owned();
        db.busy_timeout(Duration::from_millis(5000))
            .map_err(configure_failed)?;
        let journal: String = db
            .pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get(0))
            .map_err(configure_failed)?;
        if journal != "wal" {
            return Err("Could not enable WAL for the dictionary index.".to_owned());
        }
        db.pragma_update(None, "synchronous", "NORMAL")
            .map_err(configure_failed)?;
        Ok(Self { db })
    }

    pub(crate) fn scan_metadata(
        &self,
        path: &Path,
        stamp: FileStamp,
        identity: &str,
    ) -> Result<Option<ScanMetadata>, String> {
        let path = path
            .to_str()
            .ok_or("Scan metadata path is not valid UTF-8.")?;
        let (modified, size) = source_version(stamp)?;
        self.db
            .query_row(
                "SELECT title, entries, has_script FROM dictionary_scan_metadata
                 WHERE path = ?1 AND file_identity = ?2 AND modified_ns = ?3
                     AND size_bytes = ?4 AND scan_version = ?5",
                params![path, identity, modified, size, SCAN_METADATA_VERSION],
                |row| Ok((row.get(0)?, row.get::<_, i64>(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|_| "Could not read dictionary scan metadata.".to_owned())?
            .map(|(title, entries, has_script)| {
                Ok(ScanMetadata {
                    title,
                    entries: u64::try_from(entries)
                        .map_err(|_| "Invalid dictionary entry count.")?,
                    has_script,
                })
            })
            .transpose()
    }

    pub(crate) fn save_scan_metadata(
        &self,
        path: &Path,
        stamp: FileStamp,
        identity: &str,
        metadata: &ScanMetadata,
    ) -> Result<(), String> {
        let path = path
            .to_str()
            .ok_or("Scan metadata path is not valid UTF-8.")?;
        let (modified, size) = source_version(stamp)?;
        let entries =
            i64::try_from(metadata.entries).map_err(|_| "Too many dictionary entries.")?;
        self.db
            .execute(
                "INSERT INTO dictionary_scan_metadata
                     (path, file_identity, modified_ns, size_bytes, scan_version,
                      title, entries, has_script, cached_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, unixepoch())
                 ON CONFLICT(path) DO UPDATE SET
                     file_identity = excluded.file_identity, modified_ns = excluded.modified_ns,
                     size_bytes = excluded.size_bytes, scan_version = excluded.scan_version,
                     title = excluded.title, entries = excluded.entries,
                     has_script = excluded.has_script, cached_at = excluded.cached_at",
                params![
                    path,
                    identity,
                    modified,
                    size,
                    SCAN_METADATA_VERSION,
                    metadata.title,
                    entries,
                    metadata.has_script,
                ],
            )
            .map_err(|_| "Could not save dictionary scan metadata.")?;
        self.db
            .execute(
                "DELETE FROM dictionary_scan_metadata WHERE rowid IN (
                     SELECT rowid FROM dictionary_scan_metadata
                     ORDER BY cached_at DESC, rowid DESC LIMIT -1 OFFSET ?1
                 )",
                [MAX_SCAN_METADATA_ROWS],
            )
            .map_err(|_| "Could not prune dictionary scan metadata.")?;
        Ok(())
    }

    pub(crate) fn state(&self, path: &Path, stamp: FileStamp) -> Result<SourceState, String> {
        let path = source_path(path)?;
        let (modified, size) = source_version(stamp)?;
        let source: Option<(i64, i64, i64, i64, String)> = self
            .db
            .query_row(
                "SELECT id, entries, modified_ns, size_bytes, status
                 FROM dictionary_sources WHERE path = ?1",
                [path],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| "Could not read dictionary index state.")?;
        let Some((id, entries, stored_modified, stored_size, status)) = source else {
            return Ok(SourceState::Missing);
        };
        if stored_modified != modified || stored_size != size {
            return Ok(SourceState::Stale);
        }
        match status.as_str() {
            "ready" => Ok(SourceState::Ready {
                id,
                entries: u64::try_from(entries).map_err(|_| "Invalid dictionary entry count.")?,
            }),
            "importing" => Ok(SourceState::Importing),
            "failed" => Ok(SourceState::Failed),
            _ => Err("Invalid dictionary index state.".to_owned()),
        }
    }

    /// Commits the importing state without touching any existing entry rows.
    pub(crate) fn begin_import(
        &mut self,
        path: &Path,
        stamp: FileStamp,
        title: &str,
    ) -> Result<i64, String> {
        let path = source_path(path)?;
        let (modified, size) = source_version(stamp)?;
        let failed = |_| "Could not begin dictionary index import.".to_owned();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failed)?;
        let id = tx
            .query_row(
                "INSERT INTO dictionary_sources
                     (path, modified_ns, size_bytes, title, status, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'importing', unixepoch())
                 ON CONFLICT(path) DO UPDATE SET
                     modified_ns = excluded.modified_ns,
                     size_bytes = excluded.size_bytes,
                     title = excluded.title,
                     status = 'importing',
                     error_code = NULL,
                     updated_at = excluded.updated_at
                 WHERE dictionary_sources.status <> 'importing'
                 RETURNING id",
                params![path, modified, size, title],
                |row| row.get(0),
            )
            .optional()
            .map_err(failed)?
            .ok_or_else(|| "A dictionary index import is already in progress.".to_owned())?;
        tx.commit().map_err(failed)?;
        Ok(id)
    }

    pub(crate) fn write_import<'a>(
        &mut self,
        id: i64,
        spans: impl Iterator<Item = (&'a [u8], u64, Option<u64>)>,
    ) -> Result<u64, String> {
        let failed = |_| "Could not write dictionary index import.".to_owned();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failed)?;
        let importing: bool = tx
            .query_row(
                "SELECT EXISTS(
                     SELECT 1 FROM dictionary_sources WHERE id = ?1 AND status = 'importing'
                 )",
                [id],
                |row| row.get(0),
            )
            .map_err(failed)?;
        if !importing {
            return Err("No dictionary index import is in progress for this source.".to_owned());
        }

        tx.execute("DELETE FROM dictionary_entries WHERE source_id = ?1", [id])
            .map_err(failed)?;
        let mut entries = 0_i64;
        {
            let mut insert = tx
                .prepare(
                    "INSERT INTO dictionary_entries
                         (source_id, key, record_start, record_end, position)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )
                .map_err(failed)?;
            for (key, start, end) in spans {
                let start = i64::try_from(start)
                    .map_err(|_| "Dictionary record start exceeds the SQLite integer range.")?;
                let end = end
                    .map(i64::try_from)
                    .transpose()
                    .map_err(|_| "Dictionary record end exceeds the SQLite integer range.")?
                    .unwrap_or(END_OF_FILE);
                insert
                    .execute(params![id, key, start, end, entries])
                    .map_err(failed)?;
                entries = entries
                    .checked_add(1)
                    .ok_or("Too many dictionary entries.")?;
            }
        }

        tx.execute(
            "UPDATE dictionary_sources
             SET status = 'ready', entries = ?2, error_code = NULL, updated_at = unixepoch()
             WHERE id = ?1",
            params![id, entries],
        )
        .map_err(failed)?;
        let count = u64::try_from(entries).map_err(|_| "Invalid dictionary entry count.")?;
        tx.commit().map_err(failed)?;
        Ok(count)
    }

    /// Marks rows left in `importing` by an interrupted process as failed.
    /// Call only while the app holds the single import lock.
    pub(crate) fn reset_interrupted_imports(&self) -> Result<(), String> {
        self.db
            .execute(
                "UPDATE dictionary_sources
                 SET status = 'failed', error_code = 'interrupted', updated_at = unixepoch()
                 WHERE status = 'importing'",
                [],
            )
            .map_err(|_| "Could not reset interrupted dictionary imports.".to_owned())?;
        Ok(())
    }

    pub(crate) fn fail_import(&self, id: i64, code: &str) -> Result<(), String> {
        self.db
            .execute(
                "UPDATE dictionary_sources
                 SET status = 'failed', error_code = ?2, updated_at = unixepoch()
                 WHERE id = ?1 AND status = 'importing'",
                params![id, code],
            )
            .map_err(|_| "Could not mark dictionary index import failed.")?;
        Ok(())
    }

    /// Looks up every raw span for a key, in stored position order.
    /// Callers check the source state before using a span.
    pub(crate) fn lookup_all(&self, source_id: i64, key: &[u8]) -> Result<Vec<RecordSpan>, String> {
        let mut statement = self
            .db
            .prepare(
                "SELECT record_start, record_end FROM dictionary_entries
                 WHERE source_id = ?1 AND key = ?2 ORDER BY position",
            )
            .map_err(|_| "Could not prepare a dictionary index lookup.")?;
        let rows = statement
            .query_map(params![source_id, key], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|_| "Could not look up dictionary index entries.")?;
        let mut spans = Vec::new();
        for row in rows {
            let (start, end) = row.map_err(|_| "Could not read a dictionary index entry.")?;
            let start = u64::try_from(start).map_err(|_| "Invalid dictionary record start.")?;
            let end = match end {
                END_OF_FILE => None,
                value => Some(u64::try_from(value).map_err(|_| "Invalid dictionary record end.")?),
            };
            spans.push(RecordSpan { start, end });
        }
        Ok(spans)
    }

    /// Looks up the first raw span for a key.
    #[cfg(test)]
    pub(crate) fn lookup(&self, source_id: i64, key: &[u8]) -> Result<Option<RecordSpan>, String> {
        Ok(self.lookup_all(source_id, key)?.into_iter().next())
    }

    /// Stored dictionary title for a source path, when the index has one.
    pub(crate) fn title(&self, path: &Path) -> Result<Option<String>, String> {
        let path = source_path(path)?;
        self.db
            .query_row(
                "SELECT title FROM dictionary_sources WHERE path = ?1",
                [path],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| "Could not read dictionary title.".to_owned())
    }

    pub(crate) fn prune(&self, paths: &[PathBuf]) -> Result<(), String> {
        let paths = paths
            .iter()
            .map(|path| source_path(path))
            .collect::<Result<Vec<_>, _>>()?;
        let sql = if paths.is_empty() {
            "DELETE FROM dictionary_sources".to_owned()
        } else {
            let parameters = vec!["?"; paths.len()].join(", ");
            format!("DELETE FROM dictionary_sources WHERE path NOT IN ({parameters})")
        };
        self.db
            .execute(&sql, params_from_iter(paths))
            .map_err(|_| "Could not prune dictionary index sources.")?;
        Ok(())
    }
}

/// Imports one already-open MDX file into the index.
///
/// The source is marked `importing` in its own committed transaction, then all
/// key spans replace the previous rows in one transaction. A failed write marks
/// the source failed; any old rows stay behind that state and are never served.
pub(crate) fn import_mdx(
    index: &mut DictionaryIndex,
    path: &Path,
    mdx: &Mdx,
) -> Result<u64, String> {
    let stamp = super::stamp(path).map_err(|_| "Could not read dictionary metadata.".to_owned())?;
    let title = mdx
        .header()
        .get("Title")
        .or_else(|| mdx.header().get("title"))
        .filter(|title| !title.trim().is_empty())
        .cloned()
        .or_else(|| {
            path.file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
        })
        .unwrap_or_default();
    let id = index.begin_import(path, stamp, &title)?;
    match index.write_import(id, mdx.key_spans()) {
        Ok(entries) => Ok(entries),
        Err(error) => {
            let _ = index.fail_import(id, "import_failed");
            Err(error)
        }
    }
}

#[cfg(test)]
fn fixture_mdx() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mdict/langnext-v2.mdx")
}

fn source_path(path: &Path) -> Result<String, String> {
    canonical_or_original(path)
        .into_os_string()
        .into_string()
        .map_err(|_| "Dictionary index path is not valid UTF-8.".to_owned())
}

fn source_version(stamp: FileStamp) -> Result<(i64, i64), String> {
    let size = i64::try_from(stamp.len)
        .map_err(|_| "Dictionary file size exceeds the SQLite integer range.")?;
    let nanos = match stamp.modified.map(|time| time.duration_since(UNIX_EPOCH)) {
        Some(Ok(duration)) => duration.as_nanos() as i128,
        Some(Err(error)) => -(error.duration().as_nanos() as i128),
        None => 0,
    };
    let modified = i64::try_from(nanos)
        .map_err(|_| "Dictionary modification time exceeds the SQLite integer range.")?;
    Ok((modified, size))
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::time::{Duration, UNIX_EPOCH};

    use tempfile::tempdir;

    use super::super::FileStamp;
    use super::{DictionaryIndex, RecordSpan, SourceState};

    fn stamp(len: u64, nanos: u64) -> FileStamp {
        FileStamp {
            len,
            modified: Some(UNIX_EPOCH + Duration::from_nanos(nanos)),
            #[cfg(windows)]
            file_id: None,
        }
    }

    #[test]
    fn index_store_imports_duplicate_keys_in_order() {
        let directory = tempdir().unwrap();
        let mut index = DictionaryIndex::open_at(directory.path()).unwrap();
        let path = directory.path().join("example.mdx");
        std::fs::write(&path, []).unwrap();
        let alias = directory.path().join(".").join("example.mdx");
        let version = stamp(128, 100);
        let key = b"key\x00\xff".as_slice();

        assert_eq!(index.state(&path, version).unwrap(), SourceState::Missing);
        let id = index.begin_import(&alias, version, "Example").unwrap();
        let mut reader = DictionaryIndex::open_at(directory.path()).unwrap();
        assert_eq!(
            reader.state(&path, version).unwrap(),
            SourceState::Importing,
        );
        assert!(reader.begin_import(&path, version, "Concurrent").is_err());
        assert_eq!(index.lookup(id, key).unwrap(), None);

        let spans = [(key, 20, Some(24)), (key, 5, Some(12)), (b"Key", 24, None)];
        assert_eq!(index.write_import(id, spans.into_iter()).unwrap(), 3);
        assert_eq!(
            reader.state(&path, version).unwrap(),
            SourceState::Ready { id, entries: 3 },
        );
        assert_eq!(
            reader.lookup(id, key).unwrap(),
            Some(RecordSpan {
                start: 20,
                end: Some(24),
            }),
        );
        assert_eq!(
            reader.lookup(id, b"Key").unwrap(),
            Some(RecordSpan {
                start: 24,
                end: None,
            }),
        );
        assert_eq!(reader.lookup(id, b"key").unwrap(), None);
    }

    #[test]
    fn index_store_reports_stale_and_replaces() {
        let directory = tempdir().unwrap();
        let mut index = DictionaryIndex::open_at(directory.path()).unwrap();
        let path = directory.path().join("example.mdx");
        let old = stamp(128, 100);
        let new = stamp(128, 200);
        let id = index.begin_import(&path, old, "Old").unwrap();
        index
            .write_import(id, [(b"old".as_slice(), 0, None)].into_iter())
            .unwrap();

        assert_eq!(index.state(&path, new).unwrap(), SourceState::Stale);
        assert_eq!(
            index.state(&path, stamp(129, 100)).unwrap(),
            SourceState::Stale,
        );
        let replacement = index.begin_import(&path, new, "New").unwrap();
        assert_eq!(index.state(&path, old).unwrap(), SourceState::Stale);
        assert_eq!(index.state(&path, new).unwrap(), SourceState::Importing);
        assert_eq!(
            index.lookup(id, b"old").unwrap(),
            Some(RecordSpan {
                start: 0,
                end: None,
            }),
        );

        index
            .write_import(replacement, [(b"new".as_slice(), 42, None)].into_iter())
            .unwrap();
        assert_eq!(
            index.state(&path, new).unwrap(),
            SourceState::Ready {
                id: replacement,
                entries: 1,
            },
        );
        assert_eq!(index.lookup(replacement, b"old").unwrap(), None);
        assert_eq!(
            index.lookup(replacement, b"new").unwrap(),
            Some(RecordSpan {
                start: 42,
                end: None,
            }),
        );
    }

    #[test]
    fn index_store_rolls_back_failed_import() {
        let directory = tempdir().unwrap();
        let mut index = DictionaryIndex::open_at(directory.path()).unwrap();
        let path = directory.path().join("example.mdx");
        let version = stamp(128, 100);
        let id = index.begin_import(&path, version, "Example").unwrap();
        index
            .write_import(id, [(b"old".as_slice(), 0, None)].into_iter())
            .unwrap();

        let replacement = index.begin_import(&path, version, "Example").unwrap();
        let invalid = [
            (b"partial".as_slice(), 1, Some(2)),
            (b"overflow", 2, Some(u64::MAX)),
        ];
        assert!(
            index
                .write_import(replacement, invalid.into_iter())
                .is_err()
        );
        let reader = DictionaryIndex::open_at(directory.path()).unwrap();
        assert_eq!(
            reader.state(&path, version).unwrap(),
            SourceState::Importing,
        );
        assert_eq!(reader.lookup(replacement, b"partial").unwrap(), None);
        assert_eq!(
            reader.lookup(id, b"old").unwrap(),
            Some(RecordSpan {
                start: 0,
                end: None,
            }),
        );

        index.fail_import(replacement, "corrupt").unwrap();
        assert_eq!(reader.state(&path, version).unwrap(), SourceState::Failed);
    }

    #[test]
    fn index_store_prunes_unconfigured_sources() {
        let directory = tempdir().unwrap();
        let mut index = DictionaryIndex::open_at(directory.path()).unwrap();
        let kept = directory.path().join("kept.mdx");
        let removed = directory.path().join("removed.mdx");
        let version = stamp(128, 100);
        let kept_id = index.begin_import(&kept, version, "Kept").unwrap();
        let removed_id = index.begin_import(&removed, version, "Removed").unwrap();
        for id in [kept_id, removed_id] {
            index
                .write_import(id, [(b"key".as_slice(), 3, None)].into_iter())
                .unwrap();
        }

        index.prune(std::slice::from_ref(&kept)).unwrap();
        assert_eq!(
            index.state(&removed, version).unwrap(),
            SourceState::Missing,
        );
        assert_eq!(index.lookup(removed_id, b"key").unwrap(), None);
        assert_eq!(
            index.state(&kept, version).unwrap(),
            SourceState::Ready {
                id: kept_id,
                entries: 1,
            },
        );

        index.prune(&[]).unwrap();
        assert_eq!(index.state(&kept, version).unwrap(), SourceState::Missing);
        assert_eq!(index.lookup(kept_id, b"key").unwrap(), None);
    }

    #[test]
    fn index_store_migrates_and_keeps_existing_lookup_rows() {
        let directory = tempdir().unwrap();
        let path = Path::new("example.mdx");
        let version = FileStamp {
            modified: None,
            ..stamp(128, 0)
        };
        let mut previous = DictionaryIndex {
            db: super::database::open_file(
                directory.path(),
                super::DATABASE_FILE,
                &super::MIGRATIONS[..1],
            )
            .unwrap(),
        };
        let id = previous.begin_import(path, version, "Example").unwrap();
        previous
            .write_import(id, [(b"key".as_slice(), 1, None)].into_iter())
            .unwrap();
        drop(previous);

        let index = DictionaryIndex::open_at(directory.path()).unwrap();
        assert!(directory.path().join("dictionaries.sqlite3").is_file());
        assert!(!directory.path().join("langnext.sqlite3").exists());

        for (pragma, expected) in [
            ("user_version", 2),
            ("foreign_keys", 1),
            ("synchronous", 1),
            ("busy_timeout", 5000),
        ] {
            let actual: i64 = index
                .db
                .pragma_query_value(None, pragma, |row| row.get(0))
                .unwrap();
            assert_eq!(actual, expected, "{pragma}");
        }
        let journal: String = index
            .db
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(journal, "wal");

        assert_eq!(
            index.state(path, stamp(128, 0)).unwrap(),
            SourceState::Ready { id, entries: 1 },
        );
        assert_eq!(
            index.lookup(id, b"key").unwrap(),
            Some(RecordSpan {
                start: 1,
                end: None
            }),
        );
    }

    #[test]
    fn index_store_resets_interrupted_imports() {
        let directory = tempdir().unwrap();
        let mut index = DictionaryIndex::open_at(directory.path()).unwrap();
        let path = directory.path().join("example.mdx");
        let version = stamp(128, 1);
        index.begin_import(&path, version, "Example").unwrap();
        assert_eq!(index.state(&path, version).unwrap(), SourceState::Importing,);

        index.reset_interrupted_imports().unwrap();
        assert_eq!(index.state(&path, version).unwrap(), SourceState::Failed);
        let recovered = index.begin_import(&path, version, "Example").unwrap();
        assert_eq!(index.state(&path, version).unwrap(), SourceState::Importing,);
        index
            .write_import(recovered, [(b"key".as_slice(), 0, None)].into_iter())
            .unwrap();
        assert_eq!(
            index.state(&path, version).unwrap(),
            SourceState::Ready {
                id: recovered,
                entries: 1,
            },
        );
    }

    #[test]
    fn index_import_mdx_uses_key_spans() {
        let directory = tempdir().unwrap();
        let mut index = DictionaryIndex::open_at(directory.path()).unwrap();
        let path = super::fixture_mdx();
        let mdx = mdict_analysis::Mdx::try_new(&path, None, false, None).unwrap();
        let entries = super::import_mdx(&mut index, &path, &mdx).unwrap();
        assert_eq!(entries, mdx.len());

        let version = super::super::stamp(&path).unwrap();
        let SourceState::Ready {
            id,
            entries: stored,
        } = index.state(&path, version).unwrap()
        else {
            panic!("source should be ready");
        };
        assert_eq!(stored, mdx.len());

        let span = index.lookup(id, b"css").unwrap().unwrap();
        let record = mdx.record_at(span.start, span.end).unwrap();
        let (_, expected) = mdx.lookup("css").unwrap().unwrap();
        assert_eq!(record, expected);
    }
}
