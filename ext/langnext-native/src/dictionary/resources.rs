//! Resource lookup for one local dictionary source.
//!
//! A source keeps its assets in its own loose folder, the primary MDD, or
//! numbered MDD volumes. Every reader uses this resolver so rendering and
//! direct reads share one precedence order and one source scope.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use mdict_analysis::Mdd;

use super::{MAX_ASSET_BYTES, MAX_REDIRECT_HOPS, code, reader_code};

const RESOURCE_REDIRECT_PREFIX: &[u8] = &[
    b'@', 0, b'@', 0, b'@', 0, b'L', 0, b'I', 0, b'N', 0, b'K', 0, b'=', 0,
];

/// One source's archives and loose-file root, in resolution order.
pub(crate) struct DictionaryResources<'a> {
    /// The primary archive first, then numbered volumes in numeric order.
    archives: &'a [&'a Mdd],
    /// This source's own loose folders, most specific first.
    loose_roots: Vec<PathBuf>,
}

impl<'a> DictionaryResources<'a> {
    pub(crate) fn new(archives: &'a [&'a Mdd]) -> Self {
        Self {
            archives,
            loose_roots: Vec::new(),
        }
    }

    /// Scopes loose assets to the folders owned by this MDX file.
    pub(crate) fn for_dictionary(mut self, mdx_path: &Path) -> Self {
        self.loose_roots.clear();
        if let Some(own) = loose_directory(mdx_path) {
            self.loose_roots.push(own);
        }
        // A folder with exactly one dictionary has no ambiguous owner, so its
        // sibling files belong to that dictionary. A shared folder stays
        // unreadable unless the file sits in the dictionary's own folder.
        if let Some(folder) = exclusive_dictionary_folder(mdx_path) {
            self.loose_roots.push(folder.to_path_buf());
        }
        self
    }

    /// Resolves a link or CSS URL to the key stored by one of the sources.
    ///
    /// The loose file tree wins, then the primary archive, then numbered
    /// volumes. A key from another dictionary is never considered.
    pub(crate) fn resolve(&self, key: &str) -> Option<String> {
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
        for candidate in &candidates {
            if candidate.is_empty() {
                continue;
            }
            if self.loose_path(candidate).is_some()
                || self.archives.iter().any(|mdd| mdd.contains_key(candidate))
            {
                return Some(candidate.clone());
            }
        }
        let target = normalized.to_lowercase();
        for mdd in self.archives {
            for stored in mdd.keys() {
                let stored = String::from_utf8_lossy(&stored).into_owned();
                if normalize_mdd_key(&stored).to_lowercase() == target {
                    return Some(stored);
                }
            }
        }
        None
    }

    /// Reads one resource through the shared precedence order.
    ///
    /// A resource larger than `limit` reports `limit`; a reader failure keeps
    /// looking so a later volume can still answer.
    pub(crate) fn read(&self, key: &str, limit: u64) -> Result<Option<Vec<u8>>, String> {
        let mut key = key.to_owned();
        let mut seen = HashSet::new();
        for hops in 0..=MAX_REDIRECT_HOPS {
            if !seen.insert(key.clone()) {
                return Err(code::CORRUPT.to_owned());
            }
            let Some(bytes) = self.read_once(&key, limit)? else {
                return Ok(None);
            };
            let Some(target) = resource_redirect_target(&bytes) else {
                return Ok(Some(bytes));
            };
            if target.is_empty() || hops == MAX_REDIRECT_HOPS {
                return Err(code::CORRUPT.to_owned());
            }
            key = target;
        }
        Err(code::CORRUPT.to_owned())
    }

    fn read_once(&self, key: &str, limit: u64) -> Result<Option<Vec<u8>>, String> {
        let mut failure = None;
        match self.read_loose(key, limit) {
            Ok(Some(bytes)) => return Ok(Some(bytes)),
            Ok(None) => {}
            Err(error) if error == code::LIMIT => return Err(error),
            Err(error) => failure = Some(error),
        }
        for mdd in self.archives {
            match read_archive(mdd, key, limit) {
                Ok(Some(bytes)) => return Ok(Some(bytes)),
                Ok(None) => {}
                Err(error) if error == code::LIMIT => return Err(error),
                Err(error) => failure = Some(error),
            }
        }
        match failure {
            Some(error) => Err(error),
            None => Ok(None),
        }
    }

    /// Reads one inline asset with the current 512 KiB budget.
    pub(crate) fn read_asset(&self, key: &str) -> Option<Vec<u8>> {
        self.read(key, MAX_ASSET_BYTES).ok().flatten()
    }

    fn read_loose(&self, key: &str, limit: u64) -> Result<Option<Vec<u8>>, String> {
        let Some(path) = self.loose_path(key) else {
            return Ok(None);
        };
        let metadata = fs::metadata(&path).map_err(|_| code::OPEN_FAILED.to_owned())?;
        if !metadata.is_file() {
            return Ok(None);
        }
        if metadata.len() > limit {
            return Err(code::LIMIT.to_owned());
        }
        fs::read(&path)
            .map(Some)
            .map_err(|_| code::OPEN_FAILED.to_owned())
    }

    fn loose_path(&self, href: &str) -> Option<PathBuf> {
        self.loose_roots
            .iter()
            .find_map(|root| companion_path(root, href))
    }
}

/// Reads an MDD resource redirect marker stored as UTF-16LE text.
fn resource_redirect_target(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.strip_prefix(&[0xFF, 0xFE]).unwrap_or(bytes);
    if !bytes.starts_with(RESOURCE_REDIRECT_PREFIX) {
        return None;
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    let text = String::from_utf16(&units).ok()?;
    let target = text.trim_start().strip_prefix("@@@LINK=")?;
    Some(target.trim().to_owned())
}

fn read_archive(mdd: &Mdd, key: &str, limit: u64) -> Result<Option<Vec<u8>>, String> {
    let Some(key) = resolve_in_archive(mdd, key) else {
        return Ok(None);
    };
    let Some((_, bytes)) = mdd
        .lookup(&key)
        .map_err(|error| reader_code(&error).to_owned())?
    else {
        return Ok(None);
    };
    if bytes.len() as u64 > limit {
        return Err(code::LIMIT.to_owned());
    }
    Ok(Some(bytes))
}

fn resolve_in_archive(mdd: &Mdd, key: &str) -> Option<String> {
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
        if !candidate.is_empty() && mdd.contains_key(&candidate) {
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

/// The loose-asset folder owned by one source: <stem>.files beside the MDX.
///
/// Two dictionaries can share a folder; they never share this folder.
pub(crate) fn loose_directory(mdx_path: &Path) -> Option<PathBuf> {
    let folder = mdx_path.parent()?;
    let stem = mdx_path.file_stem()?;
    Some(folder.join(format!("{}.files", stem.to_string_lossy())))
}

/// The folder that holds this MDX when it is the only dictionary there.
fn exclusive_dictionary_folder(mdx_path: &Path) -> Option<&Path> {
    let folder = mdx_path.parent()?;
    let entries = fs::read_dir(folder).ok()?;
    let mut dictionaries = 0usize;
    for entry in entries.flatten() {
        if entry
            .path()
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("mdx"))
        {
            dictionaries += 1;
            if dictionaries > 1 {
                return None;
            }
        }
    }
    (dictionaries == 1).then_some(folder)
}

/// Whether a single-dictionary folder holds a non-dictionary file.
fn has_sibling_assets(mdx_path: &Path) -> bool {
    let Some(folder) = exclusive_dictionary_folder(mdx_path) else {
        return false;
    };
    let Ok(entries) = fs::read_dir(folder) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let path = entry.path();
        path.is_file()
            && !path.extension().is_some_and(|extension| {
                extension.eq_ignore_ascii_case("mdx") || extension.eq_ignore_ascii_case("mdd")
            })
    })
}

/// A relative path that stays inside the source's own loose folder.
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

pub(crate) fn normalize_mdd_key(key: &str) -> String {
    key.replace('\\', "/").trim_start_matches('/').to_owned()
}

/// A resource file with the same stem as the MDX, ignoring ASCII case.
pub(crate) fn companion_mdd(mdx_path: &Path) -> Option<PathBuf> {
    super::companion_file(mdx_path, "mdd")
}

/// Resource packs may be split into `name.1.mdd`, `name.2.mdd`, and so on.
pub(crate) fn numbered_mdds(mdx_path: &Path) -> Vec<PathBuf> {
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

/// Whether a source has any resource archive or loose folder.
pub(crate) fn has_resources(mdx_path: &Path) -> bool {
    loose_directory(mdx_path).is_some_and(|directory| directory.is_dir())
        || has_sibling_assets(mdx_path)
        || companion_mdd(mdx_path).is_some()
        || !numbered_mdds(mdx_path).is_empty()
}
