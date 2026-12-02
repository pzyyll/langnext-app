//! Local MDict (.mdx/.mdd) dictionary channel.
//!
//! The native module owns all file access. It accepts configured paths,
//! opens one bounded reader per source, and returns structured data to TSX.
//! File paths never cross the module boundary: a hit issues an opaque
//! reference token bound to the opened file's identity.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use mdict_analysis::{Error as MdictError, Limits, Mdd, Mdx};
use nsh_core::prelude::*;
use walkdir::WalkDir;

mod extract;
pub(crate) mod index;
mod render;
#[cfg(test)]
mod tests;

// --- Reader limits ----------------------------------------------------------
//
// These bound every allocation in the MDict reader. They are deliberately
// conservative: a real dictionary key index is far smaller, and a hostile or
// damaged file must fail before it can reserve desktop-sized memory.

/// Largest header text block accepted.
const MAX_HEADER_BYTES: u64 = 16 * 1024 * 1024;
/// Largest decompressed key index (key text plus offsets).
const MAX_KEY_INDEX_BYTES: u64 = 64 * 1024 * 1024;
/// Largest stored (compressed or encrypted) block.
const MAX_COMPRESSED_BLOCK_BYTES: u64 = 32 * 1024 * 1024;
/// Largest decompressed block.
const MAX_DECOMPRESSED_BLOCK_BYTES: u64 = 64 * 1024 * 1024;
/// Largest single decoded record.
const MAX_RECORD_BYTES: u64 = 8 * 1024 * 1024;
/// Largest single MDD resource returned to TSX.
const MAX_RESOURCE_BYTES: u64 = 8 * 1024 * 1024;
/// Largest same-name PNG used as a dictionary icon. Larger files keep the default icon.
const MAX_COVER_BYTES: u64 = 4 * 1024 * 1024;
/// Largest number of keys accepted in one file. Large real dictionaries
/// (for example the enhanced ECDICT) carry more than three million entries.
const MAX_ENTRIES: u64 = 5_000_000;
/// Largest MDX or MDD file opened.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Maximum configured sources used by one lookup.
const MAX_SOURCES: usize = 32;
/// Maximum dictionaries kept open at once.
const MAX_OPEN_DICTIONARIES: usize = 4;
/// Maximum estimated key-index memory kept open.
const MAX_INDEX_MEMORY_BYTES: u64 = 128 * 1024 * 1024;
/// Maximum issued reference tokens kept in memory.
const MAX_REFERENCES: usize = 64;
/// Maximum concurrent open and parse jobs.
const MAX_PARALLEL_OPENS: usize = 2;
/// Maximum @@@LINK= hops followed inside one dictionary.
const MAX_REDIRECT_HOPS: usize = 5;

/// Largest raw asset inlined into an entry fragment.
const MAX_ASSET_BYTES: u64 = 512 * 1024;
/// Final document budget for the WebView, matching the TSX document builder.
const MAX_DOCUMENT_BYTES: usize = 1_572_864;
/// Bytes reserved for the wrapper the TSX document builder adds.
const DOCUMENT_RESERVE_BYTES: usize = 32 * 1024;
/// Largest fragment this module may return.
const MAX_FRAGMENT_BYTES: usize = MAX_DOCUMENT_BYTES - DOCUMENT_RESERVE_BYTES;

/// At most four phonetic lines are shown on the summary card.
const MAX_PHONETICS: usize = 4;
/// At most 24 gloss lines are shown on the summary card.
const MAX_GLOSSES: usize = 24;
/// Longest gloss line shown on the summary card, in characters.
const MAX_GLOSS_CHARS: usize = 1000;
/// At most eight metadata notes are shown on the summary card.
const MAX_NOTES: usize = 8;

/// Stable error codes shared with TSX.
pub(crate) mod code {
    pub(crate) const OPEN_FAILED: &str = "open_failed";
    pub(crate) const CORRUPT: &str = "corrupt";
    pub(crate) const UNSUPPORTED: &str = "unsupported";
    pub(crate) const LIMIT: &str = "limit";
    pub(crate) const TOO_MANY_ENTRIES: &str = "too_many_entries";
    pub(crate) const STALE_REFERENCE: &str = "stale_reference";
    pub(crate) const MISSING: &str = "missing";
    pub(crate) const TOO_LARGE: &str = "too_large";
    pub(crate) const CHANGED: &str = "changed";
    pub(crate) const INVALID_INPUT: &str = "invalid_input";
    pub(crate) const UNKNOWN: &str = "unknown";
}

/// One scanned dictionary file.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalScanSource {
    /// Canonical path of the dictionary file.
    pub path: String,
    /// Dictionary title from its header, or the file name.
    pub title: String,
    /// Number of key entries.
    pub entries: u64,
    /// Size of the MDX file in bytes.
    pub bytes: u64,
    /// Whether a companion MDD file exists.
    pub has_resources: bool,
    /// Whether sampled records carry a script or an inline event handler.
    pub has_script: bool,
}

/// One file that could not be scanned.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalScanError {
    /// Path that failed to open.
    pub path: String,
    /// Stable error code.
    pub code: String,
}

/// Result of scanning one directory or one file.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalScanResult {
    /// Dictionaries that opened.
    pub sources: Vec<LocalScanSource>,
    /// Files that did not open.
    pub errors: Vec<LocalScanError>,
}

/// One pronunciation line of a summary.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalPhonetic {
    /// Source label, such as IPA.
    pub label: String,
    /// Pronunciation text.
    pub ipa: String,
}

/// One sense of a summary.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalSense {
    /// Part of speech, or an empty string when the source has none.
    pub part_of_speech: String,
    /// Up to 24 definition lines.
    pub glosses: Vec<String>,
    /// Example sentence when the source provides one.
    pub example: Option<String>,
    /// Translation of the example when the source provides one.
    pub example_translation: Option<String>,
}

/// Compact dictionary entry for the summary card.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalSummary {
    /// Resolved key of the entry.
    pub term: String,
    /// At most four pronunciation lines.
    pub phonetics: Vec<LocalPhonetic>,
    /// Extracted senses; empty when the record has no readable text.
    pub senses: Vec<LocalSense>,
    /// Source notes such as frequency bands.
    pub notes: Vec<String>,
}

/// Opaque reference to a rendered entry.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalFullEntry {
    /// Reference token issued for the dictionary source.
    pub dictionary: String,
    /// Resolved key of the entry.
    pub term: String,
    /// Dictionary title from its header, index, or file name.
    pub title: String,
}

/// A hit and its optional full-entry reference.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalLookupHit {
    /// Summary shown on the card.
    pub entry: LocalSummary,
    /// Full-entry reference, present when the record is renderable.
    pub full_entry: Option<LocalFullEntry>,
}

/// Result of one local lookup.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalLookup {
    /// The first hit, if any.
    pub hit: Option<LocalLookupHit>,
    /// Every enabled dictionary that matched, in source order.
    pub hits: Vec<LocalLookupHit>,
    /// Stable code of a read failure that did not produce a hit.
    pub failure: Option<String>,
    /// True when at least one configured source has no usable index yet.
    pub index_pending: bool,
}

/// Result of one index build pass.
#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct LocalIndexReport {
    /// Sources imported or reimported in this pass.
    pub indexed: u32,
    /// Sources already ready with the current stamp.
    pub skipped: u32,
    /// Sources that could not be opened or imported.
    pub failed: u32,
}

/// Index state of one configured source.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalIndexStatus {
    /// Canonical path of the source file.
    pub path: String,
    /// One of ready, importing, stale, failed, missing.
    pub state: String,
    /// Number of indexed keys for a ready source.
    pub entries: u64,
}

/// Sanitized full-entry document fragment.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalRenderedEntry {
    /// Sanitized HTML fragment, empty when the record is oversize.
    pub html: String,
    /// Whether even the asset-free fragment exceeds the document budget.
    pub oversize: bool,
    /// Number of assets skipped because they were missing or too large.
    pub skipped_assets: u32,
}

/// Native operations for the local dictionary channel.
#[module]
pub struct DictionaryNative;

#[module]
impl DictionaryNative {
    /// Scans one directory (optionally with subfolders), or one MDX file, off the UI thread.
    pub async fn scan_local(directory: String, recursive: bool) -> Result<LocalScanResult, String> {
        let target = directory.trim().to_owned();
        if target.is_empty() {
            return Err(code::INVALID_INPUT.to_owned());
        }
        let directory = data_dir();
        blocking(move || {
            let cache = directory.as_deref().and_then(open_index_at);
            scan_sync(&target, recursive, cache.as_ref())
        })
        .await
        .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Reports whether the configured paths currently contain a dictionary.
    pub async fn sources_available(
        files: Vec<String>,
        directories: Vec<String>,
        recursive: bool,
    ) -> Result<bool, String> {
        blocking(move || sources_available_sync(&files, &directories, recursive))
            .await
            .map_err(|_| code::UNKNOWN.to_owned())
    }

    /// Looks up a term in configured sources, with user-ranked dictionaries first.
    pub async fn lookup_local(
        term: String,
        files: Vec<String>,
        directories: Vec<String>,
        disabled: Vec<String>,
        recursive: bool,
        priority: Vec<String>,
    ) -> Result<LocalLookup, String> {
        let directory = data_dir();
        blocking(move || match directory {
            Some(directory) => lookup_local_at(
                &directory,
                &term,
                &files,
                &directories,
                &disabled,
                recursive,
                &priority,
            ),
            None => lookup_local_sync(&term, &files, &directories, &disabled, recursive, &priority),
        })
        .await
        .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Looks up a term in one referenced dictionary.
    pub async fn lookup_in_dictionary(
        dictionary: String,
        term: String,
    ) -> Result<LocalLookup, String> {
        let directory = data_dir();
        blocking(move || match directory {
            Some(directory) => lookup_in_dictionary_at(&directory, &dictionary, &term),
            None => lookup_in_dictionary_sync(&dictionary, &term),
        })
        .await
        .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Renders one entry, optionally inlining its MDD assets.
    pub async fn render_entry(
        dictionary: String,
        term: String,
        include_assets: bool,
    ) -> Result<LocalRenderedEntry, String> {
        let directory = data_dir();
        blocking(move || match directory {
            Some(directory) => render_entry_at(&directory, &dictionary, &term, include_assets),
            None => render_entry_sync(&dictionary, &term, include_assets),
        })
        .await
        .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Reads one resource from the referenced dictionary's companion MDD.
    pub async fn read_resource(dictionary: String, key: String) -> Result<Vec<u8>, String> {
        blocking(move || read_resource_sync(&dictionary, &key))
            .await
            .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Reads the PNG beside an MDX file when it has the same name. Empty means use the default icon.
    pub async fn read_cover(path: String) -> Result<Vec<u8>, String> {
        let target = path.trim().to_owned();
        blocking(move || read_cover_sync(Path::new(&target)))
            .await
            .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Builds or refreshes the SQLite index for the configured sources.
    pub async fn index_local(
        files: Vec<String>,
        directories: Vec<String>,
        recursive: bool,
    ) -> Result<LocalIndexReport, String> {
        let directory = data_dir().ok_or_else(|| code::OPEN_FAILED.to_owned())?;
        blocking(move || index_local_at(&directory, &files, &directories, recursive))
            .await
            .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Reports the index state of each configured source.
    pub async fn index_status(
        files: Vec<String>,
        directories: Vec<String>,
        recursive: bool,
    ) -> Result<Vec<LocalIndexStatus>, String> {
        let directory = data_dir().ok_or_else(|| code::OPEN_FAILED.to_owned())?;
        blocking(move || index_status_at(&directory, &files, &directories, recursive))
            .await
            .map_err(|_| code::UNKNOWN.to_owned())?
    }

    /// Opens the platform directory picker, or returns null when cancelled.
    pub async fn pick_local_directory() -> Result<Option<String>, String> {
        pick_directory().await
    }

    /// Opens the platform file picker, or returns null when cancelled.
    pub async fn pick_local_files() -> Result<Option<Vec<String>>, String> {
        pick_files().await
    }

    /// Classifies candidate import paths as `"folder"`, `"file"`, `"unsupported"`, or `"missing"`.
    pub async fn classify_local_paths(paths: Vec<String>) -> Result<Vec<String>, String> {
        blocking(move || classify_local_paths_sync(&paths))
            .await
            .map_err(|_| code::UNKNOWN.to_owned())
    }
}

#[cfg(windows)]
async fn pick_directory() -> Result<Option<String>, String> {
    let selected = rfd::AsyncFileDialog::new().pick_folder().await;
    Ok(selected.map(|folder| folder.path().to_string_lossy().into_owned()))
}

#[cfg(not(windows))]
async fn pick_directory() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(windows)]
async fn pick_files() -> Result<Option<Vec<String>>, String> {
    let selected = rfd::AsyncFileDialog::new()
        .add_filter("MDict dictionary", &["mdx"])
        .pick_files()
        .await;
    Ok(selected.map(|files| {
        files
            .into_iter()
            .map(|file| file.path().to_string_lossy().into_owned())
            .collect()
    }))
}

#[cfg(not(windows))]
async fn pick_files() -> Result<Option<Vec<String>>, String> {
    Ok(None)
}

// --- Scanning ----------------------------------------------------------------

fn classify_local_path_sync(raw: &str) -> &'static str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "unsupported";
    }
    let path = Path::new(trimmed);
    match fs::metadata(path) {
        Ok(meta) if meta.is_dir() => "folder",
        Ok(meta) if meta.is_file() => {
            if has_mdx_extension(path) {
                "file"
            } else {
                "unsupported"
            }
        }
        Ok(_) => "unsupported",
        Err(_) => "missing",
    }
}

fn classify_local_paths_sync(paths: &[String]) -> Vec<String> {
    paths
        .iter()
        .map(|path| classify_local_path_sync(path).to_owned())
        .collect()
}

fn ensure_resource_size(len: u64) -> Result<(), String> {
    if len > MAX_RESOURCE_BYTES {
        return Err(code::TOO_LARGE.to_owned());
    }
    Ok(())
}

fn reader_limits() -> Limits {
    Limits {
        max_header_bytes: MAX_HEADER_BYTES,
        max_key_index_bytes: MAX_KEY_INDEX_BYTES,
        max_compressed_block_bytes: MAX_COMPRESSED_BLOCK_BYTES,
        max_decompressed_block_bytes: MAX_DECOMPRESSED_BLOCK_BYTES,
        max_record_bytes: MAX_RECORD_BYTES,
        max_entries: MAX_ENTRIES,
        max_file_bytes: MAX_FILE_BYTES,
    }
}

fn scan_sync(
    target: &str,
    recursive: bool,
    cache: Option<&index::DictionaryIndex>,
) -> Result<LocalScanResult, String> {
    let path = Path::new(target);
    let metadata = fs::metadata(path).map_err(|_| code::OPEN_FAILED.to_owned())?;
    let mut result = LocalScanResult {
        sources: Vec::new(),
        errors: Vec::new(),
    };
    if metadata.is_file() {
        scan_one(path, cache, &mut result);
        return Ok(result);
    }
    if !metadata.is_dir() {
        return Err(code::INVALID_INPUT.to_owned());
    }
    let files =
        list_mdx_files(path, recursive, MAX_SOURCES).map_err(|_| code::OPEN_FAILED.to_owned())?;
    for file in files {
        scan_one(&file, cache, &mut result);
    }
    Ok(result)
}

fn scan_one(path: &Path, cache: Option<&index::DictionaryIndex>, result: &mut LocalScanResult) {
    let path = canonical_or_original(path);
    match read_scan_source(&path, cache) {
        Ok(source) => result.sources.push(source),
        Err(code) => result.errors.push(LocalScanError {
            path: path.to_string_lossy().into_owned(),
            code,
        }),
    }
}

/// How many records a scan reads when it looks for scripts. A dictionary that
/// runs one script runs it from a template shared by its entries.
const SCRIPT_PROBE_RECORDS: usize = 128;

/// Whether the sampled records carry a `<script>` element or an inline handler.
fn records_include_script(mdx: &Mdx) -> bool {
    let total = mdx.len() as usize;
    if total == 0 {
        return false;
    }
    let stride = (total / SCRIPT_PROBE_RECORDS).max(1);
    for (index, (_, start, end)) in mdx.key_spans().enumerate() {
        if index % stride != 0 {
            continue;
        }
        let Ok(record) = mdx.record_at(start, end) else {
            continue;
        };
        if record_carries_script(&record) {
            return true;
        }
    }
    false
}

fn record_carries_script(record: &[u8]) -> bool {
    let text = String::from_utf8_lossy(record).to_ascii_lowercase();
    if text.contains("<script") {
        return true;
    }
    // An inline handler is the other way a record runs code.
    text.contains(" onclick=")
        || text.contains(" onload=")
        || text.contains(" onmouseover=")
        || text.contains(" onmouseout=")
}

pub(crate) struct ScanMetadata {
    title: String,
    entries: u64,
    has_script: bool,
}

fn scan_version(path: &Path) -> std::io::Result<(FileStamp, Option<String>)> {
    let metadata = fs::metadata(path)?;
    let stamp = stamp_for(path, &metadata);
    if stamp.modified.is_none() {
        return Ok((stamp, None));
    }
    #[cfg(windows)]
    let identity = stamp.file_id.map(|id| match id {
        file_id::FileId::LowRes {
            volume_serial_number,
            file_index,
        } => format!("win-low:{volume_serial_number}:{file_index}"),
        file_id::FileId::HighRes {
            volume_serial_number,
            file_id,
        } => format!("win-high:{volume_serial_number}:{file_id}"),
        file_id::FileId::Inode {
            device_id,
            inode_number,
        } => format!("inode:{device_id}:{inode_number}"),
    });
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        Some(format!("inode:{}:{}", metadata.dev(), metadata.ino()))
    };
    #[cfg(not(any(windows, unix)))]
    let identity = None;
    Ok((stamp, identity))
}

fn read_scan_source(
    path: &Path,
    cache: Option<&index::DictionaryIndex>,
) -> Result<LocalScanSource, String> {
    let (stamp, identity) = scan_version(path).map_err(|error| io_code(&error).to_owned())?;
    let cache_key = cache.zip(identity.as_deref());
    let cached = cache_key
        .and_then(|(cache, identity)| cache.scan_metadata(path, stamp, identity).ok().flatten());
    let metadata = match cached {
        Some(metadata) => metadata,
        None => {
            let fresh = parse_scan_metadata(path)?;
            // Do not persist metadata if the file changed while the reader was open.
            if let Some((cache, identity)) = cache_key
                && scan_version(path)
                    .is_ok_and(|(current, id)| current == stamp && id.as_deref() == Some(identity))
            {
                let _ = cache.save_scan_metadata(path, stamp, identity, &fresh);
            }
            fresh
        }
    };
    Ok(LocalScanSource {
        path: path.to_string_lossy().into_owned(),
        title: metadata.title,
        entries: metadata.entries,
        bytes: stamp.len,
        has_resources: companion_mdd(path).is_some(),
        has_script: metadata.has_script,
    })
}

fn parse_scan_metadata(path: &Path) -> Result<ScanMetadata, String> {
    let permit = OpenPermits::acquire();
    let mdx = Mdx::try_new_with_limits(path, None, true, None, reader_limits())
        .map_err(|error| reader_code(&error).to_owned())?;
    drop(permit);
    Ok(ScanMetadata {
        title: dictionary_title(mdx.header(), path),
        entries: mdx.len(),
        has_script: records_include_script(&mdx),
    })
}

// --- Availability ------------------------------------------------------------

fn sources_available_sync(files: &[String], directories: &[String], recursive: bool) -> bool {
    let file_ready = files.iter().any(|file| {
        let file = file.trim();
        !file.is_empty() && has_mdx_extension(Path::new(file)) && Path::new(file).is_file()
    });
    if file_ready {
        return true;
    }
    directories.iter().any(|directory| {
        let directory = directory.trim();
        !directory.is_empty()
            && list_mdx_files(Path::new(directory), recursive, 1)
                .map(|files| !files.is_empty())
                .unwrap_or(false)
    })
}

// --- Lookup ------------------------------------------------------------------

/// Every distinct record one lookup returns for a source.
struct ResolvedEntry {
    /// The headword shown for the entry: the query term when it stores a
    /// record, otherwise the first resolved record's key.
    key: String,
    records: Vec<Vec<u8>>,
}

/// Stored headword plus record span and record reads for one source, indexed or not.
trait EntryRecords {
    fn key_spans(&self, key: &str) -> Result<Vec<(String, u64, Option<u64>)>, String>;
    fn record_at(&self, start: u64, end: Option<u64>) -> Result<Vec<u8>, String>;
}

struct MdxRecords<'a> {
    mdx: &'a Mdx,
}

impl EntryRecords for MdxRecords<'_> {
    fn key_spans(&self, key: &str) -> Result<Vec<(String, u64, Option<u64>)>, String> {
        Ok(self
            .mdx
            .key_spans()
            .filter(|(stored, _, _)| *stored == key.as_bytes())
            .map(|(stored, start, end)| (String::from_utf8_lossy(stored).into_owned(), start, end))
            .collect())
    }

    fn record_at(&self, start: u64, end: Option<u64>) -> Result<Vec<u8>, String> {
        self.mdx
            .record_at(start, end)
            .map_err(|error| reader_code(&error).to_owned())
    }
}

struct IndexedRecords<'a> {
    index: &'a index::DictionaryIndex,
    source_id: i64,
    reader: &'a Mdx,
    case_insensitive: bool,
}

impl EntryRecords for IndexedRecords<'_> {
    fn key_spans(&self, key: &str) -> Result<Vec<(String, u64, Option<u64>)>, String> {
        let exact = self.index.lookup_all(self.source_id, key.as_bytes())?;
        let mut spans: Vec<(String, u64, Option<u64>)> = exact
            .into_iter()
            .map(|span| (key.to_owned(), span.start, span.end))
            .collect();
        if self.case_insensitive {
            let folded = index::fold_lookup_key(key);
            let others =
                self.index
                    .lookup_all_folded(self.source_id, folded.as_bytes(), key.as_bytes())?;
            spans.extend(
                others
                    .into_iter()
                    .map(|(stored, span)| (stored, span.start, span.end)),
            );
        }
        Ok(spans)
    }

    fn record_at(&self, start: u64, end: Option<u64>) -> Result<Vec<u8>, String> {
        self.reader
            .record_at(start, end)
            .map_err(|error| reader_code(&error).to_owned())
    }
}

/// Resolves every record reachable from `term` inside one source.
///
/// A headword can store several records. Redirect records are followed in the
/// same source; their targets are appended in record order and a record reached
/// twice appears once. A record that fails to read does not hide the records
/// that do read; a lookup with no readable record reports the failure.
fn resolve_entry(records: &impl EntryRecords, term: &str) -> Result<Option<ResolvedEntry>, String> {
    let mut pending = VecDeque::new();
    let mut visited = HashSet::new();
    visited.insert(term.to_owned());
    pending.push_back((term.to_owned(), 0_usize, visited));
    let mut resolved: Vec<(String, Vec<u8>)> = Vec::new();
    let mut seen_records = HashSet::new();
    let mut failure = None;

    while let Some((key, hops, mut seen_keys)) = pending.pop_front() {
        let spans = match records.key_spans(&key) {
            Ok(spans) => spans,
            Err(code) => {
                failure.get_or_insert(code);
                continue;
            }
        };
        for (stored_key, start, end) in spans {
            let record = match records.record_at(start, end) {
                Ok(record) => record,
                Err(code) => {
                    failure.get_or_insert(code);
                    continue;
                }
            };
            let text = String::from_utf8_lossy(&record);
            if let Some(target) = text.trim_start().strip_prefix("@@@LINK=") {
                let target = target.trim();
                if target.is_empty() || hops >= MAX_REDIRECT_HOPS {
                    continue;
                }
                if !seen_keys.insert(target.to_owned()) {
                    continue;
                }
                pending.push_back((target.to_owned(), hops + 1, seen_keys.clone()));
                continue;
            }
            if seen_records.insert(start) {
                resolved.push((stored_key, record));
            }
        }
    }

    if resolved.is_empty() {
        return match failure {
            Some(code) => Err(code),
            None => Ok(None),
        };
    }
    let key = if resolved.iter().any(|(record_key, _)| record_key == term) {
        term.to_owned()
    } else {
        resolved[0].0.clone()
    };
    Ok(Some(ResolvedEntry {
        key,
        records: resolved.into_iter().map(|(_, record)| record).collect(),
    }))
}

fn lookup_local_sync(
    term: &str,
    files: &[String],
    directories: &[String],
    disabled: &[String],
    recursive: bool,
    priority: &[String],
) -> Result<LocalLookup, String> {
    if term.is_empty() {
        return Err(code::INVALID_INPUT.to_owned());
    }
    let sources = resolve_lookup_sources(files, directories, recursive, priority);
    if sources.paths.is_empty() && sources.failures.is_empty() {
        return Ok(finished_lookup(Vec::new(), None, false));
    }
    let disabled = disabled_paths(disabled);
    let mut hits = Vec::new();
    let mut failure = None;
    for path in &sources.paths {
        if disabled.contains(path) {
            continue;
        }
        let outcome = with_open_mdx(path, |mdx| {
            let title = dictionary_title(mdx.header(), path);
            Ok((resolve_entry(&MdxRecords { mdx }, term)?, title))
        });
        match outcome {
            Err(code) => {
                failure.get_or_insert(code);
            }
            Ok((None, _)) => {}
            Ok((Some(entry), title)) => match local_hit(path, entry, &title) {
                Ok(hit) => hits.push(hit),
                Err(code) => {
                    failure.get_or_insert(code);
                }
            },
        }
    }
    if hits.is_empty() && failure.is_none() {
        failure = sources.failures.first().map(|code| (*code).to_owned());
    }
    Ok(finished_lookup(hits, failure, false))
}

fn lookup_in_dictionary_sync(dictionary: &str, term: &str) -> Result<LocalLookup, String> {
    if dictionary.is_empty() || term.is_empty() {
        return Err(code::INVALID_INPUT.to_owned());
    }
    let reference = read_reference(dictionary)?;
    with_open_mdx(&reference.path, |mdx| {
        let Some(entry) = resolve_entry(&MdxRecords { mdx }, term)? else {
            return Ok(finished_lookup(Vec::new(), None, false));
        };
        let summary = extract::summarize_records(&entry.key, &entry.records);
        let title = dictionary_title(mdx.header(), &reference.path);
        Ok(finished_lookup(
            vec![LocalLookupHit {
                entry: summary,
                full_entry: Some(LocalFullEntry {
                    dictionary: dictionary.to_owned(),
                    term: entry.key,
                    title,
                }),
            }],
            None,
            false,
        ))
    })
}

// --- Index-backed lookup -----------------------------------------------------

static IMPORT_LOCK: Mutex<()> = Mutex::new(());
static INDEX_WARNING: std::sync::Once = std::sync::Once::new();

fn open_index_at(directory: &Path) -> Option<index::DictionaryIndex> {
    match index::DictionaryIndex::open_at(directory) {
        Ok(index) => Some(index),
        Err(error) => {
            INDEX_WARNING.call_once(|| {
                log::warn!("Dictionary index unavailable; using the MDX fallback: {error}");
            });
            None
        }
    }
}

fn source_states(
    index: &index::DictionaryIndex,
    paths: &[PathBuf],
) -> Vec<Option<index::SourceState>> {
    paths
        .iter()
        .map(|path| {
            let stamp = stamp(path).ok()?;
            index.state(path, stamp).ok()
        })
        .collect()
}

fn state_pending(state: Option<&index::SourceState>) -> bool {
    matches!(
        state,
        Some(index::SourceState::Missing)
            | Some(index::SourceState::Stale)
            | Some(index::SourceState::Importing)
    )
}

fn open_record_reader(path: &Path) -> Result<Mdx, String> {
    let permit = OpenPermits::acquire();
    let reader = Mdx::try_new_for_records_with_limits(path, reader_limits())
        .map_err(|error| reader_code(&error).to_owned())?;
    drop(permit);
    Ok(reader)
}

fn resolve_indexed_entry(
    index: &index::DictionaryIndex,
    source_id: i64,
    path: &Path,
    term: &str,
) -> Result<Option<ResolvedEntry>, String> {
    let reader = open_record_reader(path)?;
    let case_insensitive = index
        .case_insensitive(source_id)
        .map_err(|_| code::UNKNOWN.to_owned())?;
    resolve_entry(
        &IndexedRecords {
            index,
            source_id,
            reader: &reader,
            case_insensitive,
        },
        term,
    )
}

fn dictionary_title(header: &HashMap<String, String>, path: &Path) -> String {
    header
        .get("Title")
        .or_else(|| header.get("title"))
        .map(|title| title.trim())
        .filter(|title| !title.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| file_title(path))
}

fn indexed_title(index: Option<&index::DictionaryIndex>, path: &Path) -> String {
    if let Some(index) = index
        && let Ok(Some(title)) = index.title(path)
    {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    file_title(path)
}

fn file_title(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn local_hit(path: &Path, entry: ResolvedEntry, title: &str) -> Result<LocalLookupHit, String> {
    let token = issue_reference(path)?;
    let summary = extract::summarize_records(&entry.key, &entry.records);
    Ok(LocalLookupHit {
        entry: summary,
        full_entry: Some(LocalFullEntry {
            dictionary: token,
            term: entry.key,
            title: title.to_owned(),
        }),
    })
}

fn finished_lookup(
    hits: Vec<LocalLookupHit>,
    failure: Option<String>,
    index_pending: bool,
) -> LocalLookup {
    let failure = if hits.is_empty() { failure } else { None };
    LocalLookup {
        hit: hits.first().cloned(),
        hits,
        failure,
        index_pending,
    }
}

fn disabled_paths(disabled: &[String]) -> HashSet<PathBuf> {
    disabled
        .iter()
        .map(|path| path.trim())
        .filter(|path| !path.is_empty())
        .map(|path| canonical_or_original(Path::new(path)))
        .collect()
}

fn lookup_local_at(
    directory: &Path,
    term: &str,
    files: &[String],
    directories: &[String],
    disabled: &[String],
    recursive: bool,
    priority: &[String],
) -> Result<LocalLookup, String> {
    if term.is_empty() {
        return Err(code::INVALID_INPUT.to_owned());
    }
    let sources = resolve_lookup_sources(files, directories, recursive, priority);
    if sources.paths.is_empty() && sources.failures.is_empty() {
        return Ok(finished_lookup(Vec::new(), None, false));
    }
    let disabled = disabled_paths(disabled);
    let index = open_index_at(directory);
    let states = index
        .as_ref()
        .map(|index| source_states(index, &sources.paths))
        .unwrap_or_default();
    let pending = states.iter().any(|state| state_pending(state.as_ref()));
    let mut hits = Vec::new();
    let mut failure = None;

    for (position, path) in sources.paths.iter().enumerate() {
        if disabled.contains(path) {
            continue;
        }
        let state = states.get(position).and_then(|state| state.as_ref());
        if let (Some(index), Some(index::SourceState::Ready { id, .. })) = (index.as_ref(), state) {
            match resolve_indexed_entry(index, *id, path, term) {
                Ok(Some(entry)) => {
                    match local_hit(path, entry, &indexed_title(Some(index), path)) {
                        Ok(hit) => hits.push(hit),
                        Err(code) => {
                            failure.get_or_insert(code);
                        }
                    }
                    continue;
                }
                Ok(None) => continue,
                Err(code) => {
                    failure.get_or_insert(code);
                }
            }
        }
        let outcome = with_open_mdx(path, |mdx| {
            let title = dictionary_title(mdx.header(), path);
            Ok((resolve_entry(&MdxRecords { mdx }, term)?, title))
        });
        match outcome {
            Err(code) => {
                failure.get_or_insert(code);
            }
            Ok((None, _)) => {}
            Ok((Some(entry), title)) => match local_hit(path, entry, &title) {
                Ok(hit) => hits.push(hit),
                Err(code) => {
                    failure.get_or_insert(code);
                }
            },
        }
    }

    if hits.is_empty() && failure.is_none() {
        failure = sources.failures.first().map(|code| (*code).to_owned());
    }
    Ok(finished_lookup(hits, failure, pending))
}

fn lookup_in_dictionary_at(
    directory: &Path,
    dictionary: &str,
    term: &str,
) -> Result<LocalLookup, String> {
    if dictionary.is_empty() || term.is_empty() {
        return Err(code::INVALID_INPUT.to_owned());
    }
    let reference = read_reference(dictionary)?;
    if let Some(index) = open_index_at(directory)
        && let Ok(stamp) = stamp(&reference.path)
        && let Ok(index::SourceState::Ready { id, .. }) = index.state(&reference.path, stamp)
        && let Ok(Some(entry)) = resolve_indexed_entry(&index, id, &reference.path, term)
    {
        let title = indexed_title(Some(&index), &reference.path);
        let hit = local_hit(&reference.path, entry, &title)?;
        return Ok(finished_lookup(vec![hit], None, false));
    }
    lookup_in_dictionary_sync(dictionary, term)
}

fn with_mdd_only<T>(
    path: &Path,
    operation: impl FnOnce(Option<&Mdd>) -> Result<T, String>,
) -> Result<T, String> {
    let stamp = stamp(path).map_err(|_| code::OPEN_FAILED.to_owned())?;
    let mdd = match mdd_arc(path, stamp) {
        Ok(mdd) => mdd,
        Err(error) => {
            log::debug!("dictionary MDD unavailable, rendering without assets: {error}");
            None
        }
    };
    operation(mdd.as_deref())
}

fn render_record(
    records: &[Vec<u8>],
    mdd: Option<&Mdd>,
    directory: Option<&Path>,
    include_assets: bool,
) -> Result<LocalRenderedEntry, String> {
    let mut assets = MddResources::new(mdd);
    if let Some(directory) = directory {
        assets = assets.in_directory(directory);
    }
    render::render_records(records, include_assets, &mut assets)
}

fn render_entry_at(
    directory: &Path,
    dictionary: &str,
    term: &str,
    include_assets: bool,
) -> Result<LocalRenderedEntry, String> {
    if dictionary.is_empty() || term.is_empty() {
        return Err(code::INVALID_INPUT.to_owned());
    }
    let reference = read_reference(dictionary)?;
    if let Some(index) = open_index_at(directory)
        && let Ok(stamp) = stamp(&reference.path)
        && let Ok(index::SourceState::Ready { id, .. }) = index.state(&reference.path, stamp)
        && let Ok(Some(entry)) = resolve_indexed_entry(&index, id, &reference.path, term)
    {
        let folder = reference.path.parent();
        if include_assets {
            return with_mdd_only(&reference.path, |mdd| {
                render_record(&entry.records, mdd, folder, true)
            });
        }
        return render_record(&entry.records, None, folder, false);
    }
    render_entry_sync(dictionary, term, include_assets)
}

fn index_local_at(
    directory: &Path,
    files: &[String],
    directories: &[String],
    recursive: bool,
) -> Result<LocalIndexReport, String> {
    let sources = resolve_sources(files, directories, recursive);
    let mut index = index::DictionaryIndex::open_at(directory)?;
    let _guard = lock(&IMPORT_LOCK);
    index.reset_interrupted_imports()?;
    let mut report = LocalIndexReport {
        indexed: 0,
        skipped: 0,
        failed: sources.failures.len() as u32,
    };

    for path in &sources.paths {
        let stamp = match stamp(path) {
            Ok(stamp) => stamp,
            Err(_) => {
                report.failed += 1;
                continue;
            }
        };
        match index.state(path, stamp) {
            Ok(index::SourceState::Ready { .. }) => {
                report.skipped += 1;
                continue;
            }
            Ok(_) => {}
            Err(_) => {
                report.failed += 1;
                continue;
            }
        }
        let mdx = match Mdx::try_new_with_limits(path, None, true, None, reader_limits()) {
            Ok(mdx) => mdx,
            Err(_) => {
                report.failed += 1;
                continue;
            }
        };
        match index::import_mdx(&mut index, path, &mdx) {
            Ok(_) => {
                report.indexed += 1;
                evict_open_dictionary(path);
            }
            Err(_) => report.failed += 1,
        }
    }

    index.prune(&sources.paths)?;
    Ok(report)
}

fn index_status_at(
    directory: &Path,
    files: &[String],
    directories: &[String],
    recursive: bool,
) -> Result<Vec<LocalIndexStatus>, String> {
    let sources = resolve_sources(files, directories, recursive);
    let index = index::DictionaryIndex::open_at(directory)?;
    let mut statuses = Vec::with_capacity(sources.paths.len());
    for path in &sources.paths {
        let state = stamp(path)
            .ok()
            .and_then(|stamp| index.state(path, stamp).ok());
        let (state, entries) = match state {
            Some(index::SourceState::Ready { entries, .. }) => ("ready", entries),
            Some(index::SourceState::Importing) => ("importing", 0),
            Some(index::SourceState::Stale) => ("stale", 0),
            Some(index::SourceState::Failed) => ("failed", 0),
            Some(index::SourceState::Missing) | None => ("missing", 0),
        };
        statuses.push(LocalIndexStatus {
            path: canonical_or_original(path).to_string_lossy().into_owned(),
            state: state.to_owned(),
            entries,
        });
    }
    Ok(statuses)
}

fn render_entry_sync(
    dictionary: &str,
    term: &str,
    include_assets: bool,
) -> Result<LocalRenderedEntry, String> {
    if dictionary.is_empty() || term.is_empty() {
        return Err(code::INVALID_INPUT.to_owned());
    }
    let reference = read_reference(dictionary)?;
    if include_assets {
        with_open_assets(&reference.path, |mdx, mdd| {
            render_entry_with(mdx, mdd, &reference.path, term, true)
        })
    } else {
        // Asset-free rendering never opens the MDD, even when one exists.
        with_open_mdx(&reference.path, |mdx| {
            render_entry_with(mdx, None, &reference.path, term, false)
        })
    }
}

fn render_entry_with(
    mdx: &Mdx,
    mdd: Option<&Mdd>,
    path: &Path,
    term: &str,
    include_assets: bool,
) -> Result<LocalRenderedEntry, String> {
    let entry =
        resolve_entry(&MdxRecords { mdx }, term)?.ok_or_else(|| code::MISSING.to_owned())?;
    render_record(&entry.records, mdd, path.parent(), include_assets)
}

fn read_resource_sync(dictionary: &str, key: &str) -> Result<Vec<u8>, String> {
    if dictionary.is_empty() || key.is_empty() {
        return Err(code::MISSING.to_owned());
    }
    let reference = read_reference(dictionary)?;
    let mdx_stamp = stamp(&reference.path).map_err(|_| code::OPEN_FAILED.to_owned())?;
    let primary = mdd_arc(&reference.path, mdx_stamp).and_then(|mdd| match mdd {
        Some(mdd) => read_mdd_resource(&mdd, key),
        None => Ok(None),
    });
    let mut failure = match primary {
        Ok(Some(bytes)) => return Ok(bytes),
        Ok(None) => None,
        Err(error) => Some(resource_error(error)),
    };

    for archive in numbered_mdds(&reference.path) {
        let result = (|| {
            let expected = stamp(&archive).map_err(|_| code::OPEN_FAILED.to_owned())?;
            let (mdd, _) = open_mdd(&archive, expected)?;
            read_mdd_resource(&mdd, key)
        })();
        match result {
            Ok(Some(bytes)) => return Ok(bytes),
            Ok(None) => {}
            Err(error) => {
                failure.get_or_insert_with(|| resource_error(error));
            }
        }
    }
    Err(failure.unwrap_or_else(|| code::MISSING.to_owned()))
}

/// Resolves either a canonical MDD key or the relative key in a sound link.
fn read_mdd_resource(mdd: &Mdd, key: &str) -> Result<Option<Vec<u8>>, String> {
    let Some(key) = MddResources::new(Some(mdd)).resolve(key) else {
        return Ok(None);
    };
    let Some((_, bytes)) = mdd
        .lookup(&key)
        .map_err(|error| reader_code(&error).to_owned())?
    else {
        return Ok(None);
    };
    ensure_resource_size(bytes.len() as u64)?;
    Ok(Some(bytes))
}

/// Maps an MDD reader error to the stable resource error codes shared with TSX.
fn resource_error(error: String) -> String {
    // The reader applies the record limit before decoding, so an oversized
    // resource surfaces as a generic limit there.
    if error == code::LIMIT {
        code::TOO_LARGE.to_owned()
    } else {
        error
    }
}

struct SourceSet {
    paths: Vec<PathBuf>,
    failures: Vec<&'static str>,
}

fn resolve_sources(files: &[String], directories: &[String], recursive: bool) -> SourceSet {
    let mut paths = Vec::new();
    let mut seen = HashSet::new();
    let mut failures = Vec::new();
    for file in files {
        let file = file.trim();
        if file.is_empty() {
            continue;
        }
        let path = PathBuf::from(file);
        if !has_mdx_extension(&path) {
            failures.push(code::INVALID_INPUT);
            continue;
        }
        push_unique(&mut paths, &mut seen, &path);
    }
    for directory in directories {
        let directory = directory.trim();
        if directory.is_empty() {
            continue;
        }
        match list_mdx_files(Path::new(directory), recursive, MAX_SOURCES) {
            Ok(files) => {
                for file in files {
                    push_unique(&mut paths, &mut seen, &file);
                }
            }
            Err(_) => failures.push(code::OPEN_FAILED),
        }
    }
    paths.truncate(MAX_SOURCES);
    SourceSet { paths, failures }
}

fn resolve_lookup_sources(
    files: &[String],
    directories: &[String],
    recursive: bool,
    priority: &[String],
) -> SourceSet {
    let mut sources = resolve_sources(files, directories, recursive);
    if !priority.is_empty() {
        let ranks: HashMap<_, _> = priority
            .iter()
            .enumerate()
            .map(|(rank, path)| (canonical_or_original(Path::new(path)), rank))
            .collect();
        sources
            .paths
            .sort_by_key(|path| ranks.get(path).copied().unwrap_or(usize::MAX));
    }
    sources
}

fn push_unique(paths: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, path: &Path) {
    let path = canonical_or_original(path);
    if seen.insert(path.clone()) {
        paths.push(path);
    }
}

fn list_mdx_files(
    directory: &Path,
    recursive: bool,
    limit: usize,
) -> std::io::Result<Vec<PathBuf>> {
    if !directory.metadata()?.is_dir() {
        return Err(std::io::ErrorKind::NotADirectory.into());
    }
    let walker = WalkDir::new(directory)
        .min_depth(1)
        .max_depth(if recursive { usize::MAX } else { 1 })
        .follow_links(false)
        .sort_by(|left, right| {
            // Keep top-level files in their existing order before descending.
            let left_name = left.file_name().to_string_lossy().to_lowercase();
            let right_name = right.file_name().to_string_lossy().to_lowercase();
            left.file_type()
                .is_dir()
                .cmp(&right.file_type().is_dir())
                .then_with(|| left_name.cmp(&right_name))
                .then_with(|| left.path().cmp(right.path()))
        });
    let mut files = Vec::new();
    for entry in walker {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) if error.depth() == 0 => return Err(error.into()),
            Err(_) => continue,
        };
        let path = entry.path();
        if has_mdx_extension(path) && path.is_file() {
            files.push(entry.into_path());
            if files.len() == limit {
                break;
            }
        }
    }
    Ok(files)
}

fn has_mdx_extension(path: &Path) -> bool {
    path.extension()
        .map(|extension| extension.eq_ignore_ascii_case("mdx"))
        .unwrap_or(false)
}

fn canonical_or_original(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

// --- MDD resource access -----------------------------------------------------

pub(crate) struct MddResources<'a> {
    mdd: Option<&'a Mdd>,
    /// Directory that holds the MDX. Stylesheets may live here instead of an MDD.
    directory: Option<PathBuf>,
}

impl<'a> MddResources<'a> {
    fn new(mdd: Option<&'a Mdd>) -> Self {
        Self {
            mdd,
            directory: None,
        }
    }

    fn in_directory(mut self, directory: &Path) -> Self {
        self.directory = Some(directory.to_path_buf());
        self
    }

    /// Resolves a link or CSS URL to the exact key stored in the MDD.
    fn resolve(&self, key: &str) -> Option<String> {
        let mdd = self.mdd?;
        let normalized = normalize_mdd_key(key);
        if normalized.is_empty() {
            return None;
        }
        let escaped = normalized.replace('/', "\\");
        let candidates = [
            key.to_owned(),
            normalized.clone(),
            format!("/{normalized}"),
            escaped.clone(),
            format!("\\{escaped}"),
        ];
        for candidate in candidates {
            if candidate.is_empty() {
                continue;
            }
            if mdd.contains_key(&candidate) {
                return Some(candidate);
            }
        }
        let target = normalized.to_lowercase();
        for stored in mdd.keys() {
            let stored = String::from_utf8_lossy(&stored).into_owned();
            if normalize_mdd_key(&stored).to_lowercase() == target {
                return Some(stored);
            }
        }
        None
    }

    /// Reads one asset after resolving its key.
    fn read(&self, key: &str) -> Option<Vec<u8>> {
        if let Some(bytes) = self.read_mdd(key) {
            return Some(bytes);
        }
        self.read_companion(key)
    }

    fn read_mdd(&self, key: &str) -> Option<Vec<u8>> {
        let key = self.resolve(key)?;
        let mdd = self.mdd?;
        mdd.lookup(&key).ok().flatten().map(|(_, bytes)| bytes)
    }

    /// Reads a stylesheet or image that sits next to the MDX, not inside an MDD.
    fn read_companion(&self, href: &str) -> Option<Vec<u8>> {
        let directory = self.directory.as_ref()?;
        let path = companion_path(directory, href)?;
        let bytes = fs::read(path).ok()?;
        if bytes.len() as u64 > MAX_ASSET_BYTES {
            return None;
        }
        Some(bytes)
    }
}

/// A relative path that stays inside the dictionary directory.
fn companion_path(directory: &Path, href: &str) -> Option<PathBuf> {
    let href = href.split(['?', '#']).next().unwrap_or(href).trim();
    if href.is_empty() || href.contains(':') || href.starts_with("//") {
        return None;
    }
    let relative = href.trim_start_matches(['/', '\\']).replace('\\', "/");
    let mut path = directory.to_path_buf();
    let mut pushed = false;
    for part in relative.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            other => {
                path.push(other);
                pushed = true;
            }
        }
    }
    if !pushed {
        return None;
    }
    let root = directory.canonicalize().ok()?;
    let full = path.canonicalize().ok()?;
    full.starts_with(&root).then_some(full)
}

fn normalize_mdd_key(key: &str) -> String {
    key.replace('\\', "/").trim_start_matches('/').to_owned()
}

// --- Open cache --------------------------------------------------------------

struct OpenDictionary {
    path: PathBuf,
    mdx: Arc<Mdx>,
    mdd: Option<Arc<Mdd>>,
    mdx_stamp: FileStamp,
    mdd_stamp: Option<FileStamp>,
    index_bytes: u64,
    last_used: u64,
}

#[derive(Default)]
struct Cache {
    entries: Vec<OpenDictionary>,
    clock: u64,
}

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(|| Mutex::new(Cache::default()));

/// Runs one operation with only the MDX open.
///
/// Lookup and summary extraction must not depend on the companion MDD: a
/// damaged archive is a missing asset source, not a broken dictionary.
fn with_open_mdx<T>(
    path: &Path,
    operation: impl FnOnce(&Mdx) -> Result<T, String>,
) -> Result<T, String> {
    let (mdx, _) = open_mdx_arc(path)?;
    operation(&mdx)
}

/// Runs one asset-rendering operation with the MDX and, when it opens, its MDD.
///
/// An MDD that fails to open or validate degrades to asset-free rendering.
fn with_open_assets<T>(
    path: &Path,
    operation: impl FnOnce(&Mdx, Option<&Mdd>) -> Result<T, String>,
) -> Result<T, String> {
    let (mdx, mdx_stamp) = open_mdx_arc(path)?;
    let mdd = match mdd_arc(path, mdx_stamp) {
        Ok(mdd) => mdd,
        Err(error) => {
            log::debug!("dictionary MDD unavailable, rendering without assets: {error}");
            None
        }
    };
    operation(&mdx, mdd.as_deref())
}

fn open_mdx_arc(path: &Path) -> Result<(Arc<Mdx>, FileStamp), String> {
    let mdx_stamp = stamp(path).map_err(|_| code::OPEN_FAILED.to_owned())?;
    let mdx = match cached_mdx(path, mdx_stamp) {
        Some(mdx) => mdx,
        None => open_mdx(path, mdx_stamp)?,
    };
    evict();
    Ok((mdx, mdx_stamp))
}

/// Returns the companion MDD, opening and caching it on first use.
///
/// A missing companion or a stale cache entry yields `None`.
fn mdd_arc(path: &Path, mdx_stamp: FileStamp) -> Result<Option<Arc<Mdd>>, String> {
    let Some(companion) = companion_mdd(path) else {
        detach_mdd(path);
        return Ok(None);
    };
    let Some(expected) = stamp_optional(&companion) else {
        detach_mdd(path);
        return Ok(None);
    };
    if let Some(mdd) = cached_mdd(path, expected) {
        return Ok(Some(mdd));
    }
    let (mdd, actual) = open_mdd(&companion, expected)?;
    attach_mdd(path, mdx_stamp, Some(actual), mdd.clone());
    evict();
    Ok(Some(mdd))
}

fn cached_mdx(path: &Path, stamp: FileStamp) -> Option<Arc<Mdx>> {
    let mut cache = lock(&CACHE);
    let index = cache.entries.iter().position(|entry| entry.path == path)?;
    if cache.entries[index].mdx_stamp != stamp {
        cache.entries.remove(index);
        return None;
    }
    let clock = next_clock(&mut cache);
    cache.entries[index].last_used = clock;
    Some(cache.entries[index].mdx.clone())
}

fn cached_mdd(path: &Path, stamp: FileStamp) -> Option<Arc<Mdd>> {
    let mut cache = lock(&CACHE);
    let index = cache.entries.iter().position(|entry| entry.path == path)?;
    if cache.entries[index].mdd_stamp != Some(stamp) {
        detach_mdd_locked(&mut cache, index);
        return None;
    }
    let clock = next_clock(&mut cache);
    cache.entries[index].last_used = clock;
    cache.entries[index].mdd.clone()
}

fn detach_mdd(path: &Path) {
    let mut cache = lock(&CACHE);
    if let Some(index) = cache.entries.iter().position(|entry| entry.path == path) {
        detach_mdd_locked(&mut cache, index);
    }
}

fn detach_mdd_locked(cache: &mut Cache, index: usize) {
    cache.entries[index].mdd = None;
    cache.entries[index].mdd_stamp = None;
    let mdx_bytes = cache.entries[index].mdx.index_bytes();
    cache.entries[index].index_bytes = mdx_bytes;
}

fn open_mdx(path: &Path, expected: FileStamp) -> Result<Arc<Mdx>, String> {
    let permit = OpenPermits::acquire();
    let mdx = Mdx::try_new_with_limits(path, None, true, None, reader_limits())
        .map_err(|error| reader_code(&error).to_owned())?;
    drop(permit);
    if stamp(path).map_err(|_| code::OPEN_FAILED.to_owned())? != expected {
        return Err(code::CHANGED.to_owned());
    }
    let index_bytes = mdx.index_bytes();
    let mdx = Arc::new(mdx);
    let mut cache = lock(&CACHE);
    if let Some(index) = cache.entries.iter().position(|entry| entry.path == path) {
        if cache.entries[index].mdx_stamp == expected {
            return Ok(cache.entries[index].mdx.clone());
        }
        cache.entries.remove(index);
    }
    let clock = next_clock(&mut cache);
    cache.entries.push(OpenDictionary {
        path: path.to_path_buf(),
        mdx: mdx.clone(),
        mdd: None,
        mdx_stamp: expected,
        mdd_stamp: None,
        index_bytes,
        last_used: clock,
    });
    evict_locked(&mut cache);
    Ok(mdx)
}

fn open_mdd(path: &Path, expected: FileStamp) -> Result<(Arc<Mdd>, FileStamp), String> {
    let permit = OpenPermits::acquire();
    let mdd = Mdd::try_new_with_limits(path, None, reader_limits())
        .map_err(|error| reader_code(&error).to_owned())?;
    drop(permit);
    let actual = stamp(path).map_err(|_| code::OPEN_FAILED.to_owned())?;
    if actual != expected {
        return Err(code::CHANGED.to_owned());
    }
    Ok((Arc::new(mdd), actual))
}

fn attach_mdd(path: &Path, mdx_stamp: FileStamp, stamp: Option<FileStamp>, mdd: Arc<Mdd>) {
    let mut cache = lock(&CACHE);
    if let Some(index) = cache.entries.iter().position(|entry| entry.path == path)
        && cache.entries[index].mdx_stamp == mdx_stamp
    {
        cache.entries[index].mdd = Some(mdd);
        cache.entries[index].mdd_stamp = stamp;
        cache.entries[index].index_bytes = index_bytes(&cache.entries[index]);
    }
    evict_locked(&mut cache);
}

fn index_bytes(entry: &OpenDictionary) -> u64 {
    entry.mdx.index_bytes() + entry.mdd.as_ref().map(|mdd| mdd.index_bytes()).unwrap_or(0)
}

fn evict() {
    let mut cache = lock(&CACHE);
    evict_locked(&mut cache);
}

/// Drops the full-reader cache entry for one source after its index is ready.
/// The index path no longer needs the key list, so keeping it would waste memory.
fn evict_open_dictionary(path: &Path) {
    let path = canonical_or_original(path);
    let mut cache = lock(&CACHE);
    cache.entries.retain(|entry| entry.path != path);
}

fn evict_locked(cache: &mut Cache) {
    loop {
        let total: u64 = cache.entries.iter().map(|entry| entry.index_bytes).sum();
        if cache.entries.len() <= MAX_OPEN_DICTIONARIES && total <= MAX_INDEX_MEMORY_BYTES {
            break;
        }
        if cache.entries.len() <= 1 {
            break;
        }
        let oldest = cache
            .entries
            .iter()
            .enumerate()
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(index, _)| index);
        match oldest {
            Some(index) => {
                cache.entries.remove(index);
            }
            None => break,
        }
    }
}

fn next_clock(cache: &mut Cache) -> u64 {
    cache.clock = cache.clock.wrapping_add(1);
    cache.clock
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One slot of the open and parse concurrency limit.
struct OpenPermit;

struct OpenPermits {
    active: Mutex<usize>,
    released: Condvar,
}

impl OpenPermits {
    fn acquire() -> OpenPermit {
        let permits = &*OPEN_PERMITS;
        let mut active = lock(&permits.active);
        while *active >= MAX_PARALLEL_OPENS {
            active = permits
                .released
                .wait(active)
                .unwrap_or_else(PoisonError::into_inner);
        }
        *active += 1;
        OpenPermit
    }
}

static OPEN_PERMITS: LazyLock<OpenPermits> = LazyLock::new(|| OpenPermits {
    active: Mutex::new(0),
    released: Condvar::new(),
});

impl Drop for OpenPermit {
    fn drop(&mut self) {
        // The static permits outlive every permit, so this access is safe.
        let mut active = lock(&OPEN_PERMITS.active);
        *active = active.saturating_sub(1);
        OPEN_PERMITS.released.notify_one();
    }
}

// --- File identity -----------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
    /// Volume serial and file index, read through the file-id crate. Windows
    /// keeps the same identity across in-place edits, so size and modification
    /// time are compared as well.
    #[cfg(windows)]
    file_id: Option<file_id::FileId>,
}

fn stamp(path: &Path) -> Result<FileStamp, std::io::Error> {
    let metadata = fs::metadata(path)?;
    Ok(stamp_for(path, &metadata))
}

fn stamp_optional(path: &Path) -> Option<FileStamp> {
    let metadata = fs::metadata(path).ok()?;
    Some(stamp_for(path, &metadata))
}

#[cfg(windows)]
fn stamp_for(path: &Path, metadata: &fs::Metadata) -> FileStamp {
    FileStamp {
        len: metadata.len(),
        modified: metadata.modified().ok(),
        file_id: file_id::get_file_id(path).ok(),
    }
}

#[cfg(not(windows))]
fn stamp_for(_path: &Path, metadata: &fs::Metadata) -> FileStamp {
    FileStamp {
        len: metadata.len(),
        modified: metadata.modified().ok(),
    }
}

fn companion_mdd(mdx_path: &Path) -> Option<PathBuf> {
    companion_file(mdx_path, "mdd")
}

fn companion_png(mdx_path: &Path) -> Option<PathBuf> {
    companion_file(mdx_path, "png")
}

/// A sibling file with the same stem and this extension, ignoring ASCII case.
fn companion_file(mdx_path: &Path, extension: &str) -> Option<PathBuf> {
    let desired = mdx_path.with_extension(extension);
    if desired.is_file() {
        return Some(desired);
    }
    let parent = mdx_path.parent()?;
    let stem = mdx_path.file_stem()?.to_string_lossy().to_lowercase();
    for entry in fs::read_dir(parent).ok()?.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let matches_extension = path
            .extension()
            .map(|candidate| candidate.eq_ignore_ascii_case(extension))
            .unwrap_or(false);
        if !matches_extension {
            continue;
        }
        let matches_stem = path
            .file_stem()
            .map(|candidate| candidate.to_string_lossy().to_lowercase() == stem)
            .unwrap_or(false);
        if matches_stem {
            return Some(path);
        }
    }
    None
}

fn read_cover_sync(path: &Path) -> Result<Vec<u8>, String> {
    if !has_mdx_extension(path) {
        return Ok(Vec::new());
    }
    let Some(png) = companion_png(path) else {
        return Ok(Vec::new());
    };
    let metadata = match fs::metadata(&png) {
        Ok(metadata) => metadata,
        Err(error) => {
            log::debug!("dictionary cover unavailable: {error}");
            return Ok(Vec::new());
        }
    };
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_COVER_BYTES {
        return Ok(Vec::new());
    }
    let bytes = match fs::read(&png) {
        Ok(bytes) => bytes,
        Err(error) => {
            log::debug!("dictionary cover unavailable: {error}");
            return Ok(Vec::new());
        }
    };
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok(bytes)
    } else {
        Ok(Vec::new())
    }
}

/// Resource packs may be split into `name.1.mdd`, `name.2.mdd`, and so on.
fn numbered_mdds(mdx_path: &Path) -> Vec<PathBuf> {
    let (Some(folder), Some(stem)) = (mdx_path.parent(), mdx_path.file_stem()) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let stem = stem.to_string_lossy().to_lowercase();
    let mut archives: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.extension()?.eq_ignore_ascii_case("mdd") {
                return None;
            }
            let (base, part) = path.file_stem()?.to_str()?.rsplit_once('.')?;
            if base.to_lowercase() != stem || !part.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            let part: u32 = part.parse().ok()?;
            path.is_file().then_some((part, path))
        })
        .collect();
    archives.sort_unstable();
    archives.into_iter().map(|(_, path)| path).collect()
}

// --- Opaque references -------------------------------------------------------

#[derive(Clone)]
struct Reference {
    path: PathBuf,
    stamp: FileStamp,
}

#[derive(Default)]
struct References {
    entries: HashMap<String, Reference>,
    order: VecDeque<String>,
}

static REFERENCES: LazyLock<Mutex<References>> =
    LazyLock::new(|| Mutex::new(References::default()));

fn issue_reference(path: &Path) -> Result<String, String> {
    // Tokens bind the canonical path, never the caller's spelling of it.
    let path = canonical_or_original(path);
    let stamp = stamp(&path).map_err(|_| code::OPEN_FAILED.to_owned())?;
    let mut references = lock(&REFERENCES);
    let token = loop {
        let candidate = random_token();
        if !references.entries.contains_key(&candidate) {
            break candidate;
        }
    };
    if references.entries.len() >= MAX_REFERENCES
        && let Some(oldest) = references.order.pop_front()
    {
        references.entries.remove(&oldest);
    }
    references
        .entries
        .insert(token.clone(), Reference { path, stamp });
    references.order.push_back(token.clone());
    Ok(token)
}

fn read_reference(token: &str) -> Result<Reference, String> {
    let reference = {
        let mut references = lock(&REFERENCES);
        let Some(reference) = references.entries.get(token).cloned() else {
            return Err(code::MISSING.to_owned());
        };
        references.order.retain(|existing| existing != token);
        references.order.push_back(token.to_owned());
        reference
    };
    match stamp(&reference.path) {
        Ok(current) if current == reference.stamp => Ok(reference),
        _ => {
            let mut references = lock(&REFERENCES);
            references.entries.remove(token);
            references.order.retain(|existing| existing != token);
            Err(code::STALE_REFERENCE.to_owned())
        }
    }
}

fn random_token() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut token = String::with_capacity(32);
    for round in 0..2 {
        let state = std::collections::hash_map::RandomState::new();
        let mut hasher = state.build_hasher();
        hasher.write_u64(COUNTER.fetch_add(1, Ordering::Relaxed));
        hasher.write_u128(nanos);
        hasher.write_u32(round);
        token.push_str(&format!("{:016x}", hasher.finish()));
    }
    token
}

// --- Error mapping -----------------------------------------------------------

fn reader_code(error: &MdictError) -> &'static str {
    match error {
        MdictError::Limit(message) if message.contains("too many entries") => {
            code::TOO_MANY_ENTRIES
        }
        MdictError::Limit(_) => code::LIMIT,
        MdictError::Unsupported(_) => code::UNSUPPORTED,
        MdictError::MissingField(_) | MdictError::Format(_) => code::CORRUPT,
        MdictError::Io(error) => io_code(error),
    }
}

fn io_code(_error: &std::io::Error) -> &'static str {
    // The stable code set has one code for "could not open a configured
    // source"; the concrete OS error stays in debug logs, not in TSX.
    code::OPEN_FAILED
}
