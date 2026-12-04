use super::resources::DictionaryResources;
use super::*;
use std::panic::{AssertUnwindSafe, catch_unwind};

use crate::dictionary::render as renderer;
use mdict_analysis::{Limits, Mdx};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mdict")
}

fn v2_mdx() -> PathBuf {
    fixtures().join("langnext-v2.mdx")
}

fn v2_mdd() -> PathBuf {
    fixtures().join("langnext-v2.mdd")
}

fn v3_mdx() -> PathBuf {
    fixtures().join("engine-v3.mdx")
}

fn redirects_mdx() -> PathBuf {
    fixtures().join("redirects-v2.mdx")
}

fn casefold_mdx() -> PathBuf {
    fixtures().join("casefold-v2.mdx")
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn file_list(paths: &[PathBuf]) -> Vec<String> {
    paths.iter().map(|path| path_string(path)).collect()
}

fn temp_dir() -> tempfile::TempDir {
    tempfile::tempdir().expect("temporary directory")
}

/// A 1×1 PNG. Covers must carry this signature.
const PNG_1X1: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

fn copy_fixture(source: &Path, directory: &Path, name: &str) -> PathBuf {
    let destination = directory.join(name);
    fs::copy(source, &destination).expect("copy fixture");
    destination
}

fn copy_v2(directory: &Path) -> PathBuf {
    let mdx = copy_fixture(&v2_mdx(), directory, "langnext-v2.mdx");
    copy_fixture(&v2_mdd(), directory, "langnext-v2.mdd");
    mdx
}

fn lookup(term: &str, paths: &[PathBuf]) -> LocalLookup {
    lookup_local_sync(term, &file_list(paths), &[], &[], false, &[]).expect("lookup")
}

fn lookup_in_directory(term: &str, directory: &Path) -> LocalLookup {
    lookup_local_sync(term, &[], &[path_string(directory)], &[], false, &[]).expect("lookup")
}

fn token_for(term: &str, paths: &[PathBuf]) -> String {
    lookup(term, paths)
        .hit
        .and_then(|hit| hit.full_entry)
        .map(|full| full.dictionary)
        .expect("full-entry reference")
}

fn corrupt_mdx() -> Vec<u8> {
    // A plausible header size with a checksum that cannot match.
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&8u32.to_be_bytes());
    bytes.extend_from_slice(&[0u8; 8]);
    bytes.extend_from_slice(&[0u8; 4]);
    bytes
}

#[test]
fn summary_strips_markers_and_extracts_ipa_and_part_of_speech() {
    let raw = "`1`hello`2``2`
`3`[hә'lәu] `4`-K3`2``2`
interj. 喂, 嘿 </br>
`2``4`(中高 2238/2319)";
    let summary = super::extract::summarize("hello", raw.as_bytes());
    assert_eq!(summary.phonetics.len(), 1);
    assert_eq!(summary.phonetics[0].ipa, "[hә'lәu]");
    assert_eq!(summary.senses.len(), 1);
    assert_eq!(summary.senses[0].part_of_speech, "interj.");
    assert_eq!(summary.senses[0].glosses, vec!["喂, 嘿".to_owned()]);
    assert_eq!(
        summary.notes,
        vec!["-K3".to_owned(), "(中高 2238/2319)".to_owned()]
    );

    let styled = "<b style=\"font-size:180%;\">hello</b></br></br><font color=dodgerblue>[hә'lәu] </font><font color=gray>-K3</font></br></br>interj. 喂, 嘿 </br></br><font color=gray>(中高 2238/2319)</font>";
    let summary = super::extract::summarize("hello", styled.as_bytes());
    assert_eq!(summary.phonetics.len(), 1);
    assert_eq!(summary.phonetics[0].ipa, "[hә'lәu]");
    assert_eq!(summary.senses.len(), 1);
    assert_eq!(summary.senses[0].part_of_speech, "interj.");
    assert_eq!(summary.senses[0].glosses, vec!["喂, 嘿".to_owned()]);
    assert_eq!(
        summary.notes,
        vec!["-K3".to_owned(), "(中高 2238/2319)".to_owned()]
    );
}

#[test]
fn summarizes_chinese_dictionary_pinyin_pos_and_example() {
    let html = r#"<div class="hycd_3rd">
        <div class="hycd_3rd_cixing"><div class="hycd_3rd_cixing_part"><a href="part">动</a></div></div>
        <div class="hycd_3rd_pinyin"><div class="hycd_3rd_pinyin_part"><a href="part">yànzhèng</a></div></div>
        <div class="hycd_3rd_part">
            <table><tbody>
                <tr><td class="citouci">验证</td><td><font class="pinyin">yànzhèng</font></td><td><font class="chixing">动</font></td></tr>
                <tr><td><table><tbody>
                    <tr><td><font class="chixing">动</font> verify; prove:</td></tr>
                    <tr><td><span class="hycd_3rd_zh">验证理论 </span><span class="hycd_3rd_en">verify a theory</span></td></tr>
                </tbody></table></td></tr>
            </tbody></table>
        </div>
    </div>"#;
    let summary = super::extract::summarize("验证", html.as_bytes());
    assert_eq!(summary.phonetics.len(), 1);
    assert_eq!(summary.phonetics[0].label, "拼音");
    assert_eq!(summary.phonetics[0].ipa, "yànzhèng");
    assert_eq!(summary.senses.len(), 1);
    let sense = &summary.senses[0];
    assert_eq!(sense.part_of_speech, "动");
    assert_eq!(sense.glosses, vec!["verify; prove:".to_owned()]);
    assert_eq!(sense.example.as_deref(), Some("验证理论"));
    assert_eq!(
        sense.example_translation.as_deref(),
        Some("verify a theory")
    );
}

#[test]
fn index_reader_key_spans_match_records() {
    let v2 = Mdx::try_new(v2_mdx(), None, false, None).expect("open v2 fixture");
    let v3 = Mdx::try_new(v3_mdx(), None, false, None).expect("open v3 fixture");
    for mdx in [&v2, &v3] {
        assert!(mdx.has_key_index());
        assert_eq!(mdx.key_spans().count() as u64, mdx.len());

        let (_, start, end) = mdx
            .key_spans()
            .find(|(key, _, _)| *key == b"css")
            .expect("css span");
        let (_, expected) = mdx.lookup("css").expect("lookup css").expect("css entry");
        assert_eq!(mdx.record_at(start, end).expect("css record"), expected);

        let (key, start, end) = mdx.key_spans().last().expect("last span");
        assert_eq!(key, mdx.keys().last().expect("last key"));
        assert_eq!(end, None);
        let (_, expected) = mdx
            .lookup_bytes(key)
            .expect("look up last key")
            .expect("last entry");
        assert_eq!(mdx.record_at(start, end).expect("last record"), expected);
    }

    let duplicates: Vec<_> = v2
        .key_spans()
        .filter(|(key, _, _)| *key == b"dup")
        .collect();
    let [(_, first_start, first_end), (_, second_start, second_end)] = duplicates.as_slice() else {
        panic!("expected two duplicate spans");
    };
    assert!(first_start < second_start);
    assert_eq!(*first_end, Some(*second_start));
    let (_, expected) = v2.lookup("dup").expect("lookup dup").expect("dup entry");
    assert_eq!(
        v2.record_at(*first_start, *first_end)
            .expect("first duplicate"),
        expected
    );
    assert_eq!(
        v2.record_at(*second_start, *second_end)
            .expect("second duplicate"),
        b"<p>second duplicate definition</p>"
    );
}

#[test]
fn index_reader_record_only_skips_key_index() {
    for path in [v2_mdx(), v3_mdx()] {
        let full = Mdx::try_new_with_limits(&path, None, true, None, Limits::default())
            .expect("open full reader");
        let records = Mdx::try_new_for_records_with_limits(&path, Limits::default())
            .expect("open record-only reader");
        assert!(!records.has_key_index());
        assert_eq!(records.index_bytes(), 0);
        assert_eq!(records.key_spans().count(), 0);

        let css = full
            .key_spans()
            .find(|(key, _, _)| *key == b"css")
            .expect("css span");
        let last = full.key_spans().last().expect("last span");
        for (_, start, end) in [css, last] {
            assert_eq!(
                records.record_at(start, end).expect("record-only record"),
                full.record_at(start, end).expect("full reader record")
            );
        }

        let limits = Limits {
            max_record_bytes: 1,
            ..Limits::default()
        };
        let limited = Mdx::try_new_for_records_with_limits(&path, limits)
            .expect("open record-only reader with a record limit");
        let (_, start, end) = css;
        assert!(matches!(
            records.record_at(u64::MAX, None),
            Err(MdictError::Format(_))
        ));
        assert!(matches!(
            records.record_at(start + 1, Some(start)),
            Err(MdictError::Format(_))
        ));
        assert!(matches!(
            limited.record_at(start, end),
            Err(MdictError::Limit(_))
        ));
    }
}

mod scan {
    use super::*;

    #[test]
    fn reports_a_valid_v2_row_with_title_entries_bytes_and_resources() {
        let directory = temp_dir();
        let mdx = copy_v2(directory.path());
        let result = scan_sync(&path_string(directory.path()), false, None).expect("scan");
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        assert_eq!(result.sources.len(), 1);
        let source = &result.sources[0];
        assert_eq!(source.title, "Langnext Test Dictionary");
        assert_eq!(source.entries, 14);
        assert_eq!(source.bytes, fs::metadata(&mdx).expect("metadata").len());
        assert!(source.has_resources);
        // The fixture's `css` record carries a script and an onclick handler.
        assert!(source.has_script);
        assert_eq!(
            source.path,
            fs::canonicalize(&mdx)
                .expect("canonical path")
                .to_string_lossy()
        );
    }

    #[test]
    fn keeps_valid_rows_when_one_file_is_invalid() {
        let directory = temp_dir();
        copy_v2(directory.path());
        fs::write(directory.path().join("broken.mdx"), corrupt_mdx()).expect("write broken file");
        let result = scan_sync(&path_string(directory.path()), false, None).expect("scan");
        assert_eq!(result.sources.len(), 1);
        assert_eq!(result.errors.len(), 1);
        assert_eq!(result.errors[0].code, "corrupt");
        assert!(result.errors[0].path.ends_with("broken.mdx"));
    }

    #[test]
    fn reads_a_same_name_png_cover_and_ignores_other_files() {
        let directory = temp_dir();
        let root = directory.path();
        let mdx = root.join("Dict.mdx");
        fs::write(&mdx, b"mdx").expect("write mdx");
        fs::write(root.join("Dict.PNG"), PNG_1X1).expect("write cover");
        fs::write(root.join("notes.png"), b"not-a-png").expect("write unrelated png");
        let other = root.join("Other.mdx");
        fs::write(&other, b"mdx").expect("write other mdx");

        assert_eq!(read_cover_sync(&mdx).expect("read cover"), PNG_1X1);
        assert!(read_cover_sync(&other).expect("missing cover").is_empty());

        let plain = root.join("plain.mdx");
        fs::write(&plain, b"mdx").expect("write plain mdx");
        fs::write(root.join("plain.png"), b"not a png").expect("write fake png");
        assert!(read_cover_sync(&plain).expect("reject non-png").is_empty());
        assert!(
            read_cover_sync(&root.join("notes.png"))
                .expect("ignore non-mdx")
                .is_empty()
        );
    }

    #[test]
    fn skips_a_cover_larger_than_the_icon_limit() {
        use std::io::{Seek, SeekFrom, Write};

        let directory = temp_dir();
        let mdx = directory.path().join("Big.mdx");
        fs::write(&mdx, b"mdx").expect("write mdx");
        let mut file = fs::File::create(directory.path().join("Big.png")).expect("create cover");
        file.seek(SeekFrom::Start(MAX_COVER_BYTES))
            .expect("seek past the limit");
        file.write_all(&[0]).expect("write one byte past the limit");
        assert!(read_cover_sync(&mdx).expect("oversize cover").is_empty());
    }

    #[test]
    fn recursive_scan_includes_nested_files_after_top_level_files() {
        let directory = temp_dir();
        let root = directory.path();
        let child = root.join("chapter").join("subfolder");
        fs::create_dir_all(&child).expect("create subfolder");
        let direct = copy_fixture(&v2_mdx(), root, "z-direct.mdx");
        let nested = copy_fixture(&v2_mdx(), &child, "a-nested.MDX");
        copy_fixture(&v2_mdd(), &child, "a-nested.mdd");

        let shallow = scan_sync(&path_string(root), false, None).expect("scan folder");
        assert_eq!(shallow.sources.len(), 1);
        assert_eq!(
            shallow.sources[0].path,
            path_string(&canonical_or_original(&direct))
        );

        let deep = scan_sync(&path_string(root), true, None).expect("scan subfolders");
        assert!(deep.errors.is_empty());
        assert_eq!(deep.sources.len(), 2);
        assert_eq!(deep.sources[0].path, shallow.sources[0].path);
        assert_eq!(
            deep.sources[1].path,
            path_string(&canonical_or_original(&nested))
        );
        assert!(deep.sources[1].has_resources);
    }

    #[test]
    fn a_nested_dictionary_is_available_indexed_and_searchable_only_in_recursive_mode() {
        let directory = temp_dir();
        let child = directory.path().join("chapter").join("subfolder");
        fs::create_dir_all(&child).expect("create subfolder");
        let mdx = copy_v2(&child);
        let folders = [path_string(directory.path())];
        let data = temp_dir();

        assert!(!sources_available_sync(&[], &folders, false));
        assert!(sources_available_sync(&[], &folders, true));
        let fallback =
            lookup_local_sync("css", &[], &folders, &[], true, &[]).expect("direct lookup");
        assert!(fallback.hit.is_some());

        let report = index_local_at(data.path(), &[], &folders, false).expect("shallow index");
        assert_eq!(report.indexed, 0);
        let report = index_local_at(data.path(), &[], &folders, true).expect("recursive index");
        assert_eq!(report.indexed, 1);
        let status = index_status_at(data.path(), &[], &folders, true).expect("index status");
        assert_eq!(status.len(), 1);
        assert_eq!(status[0].path, path_string(&canonical_or_original(&mdx)));
        assert_eq!(status[0].state, "ready");
        let indexed =
            lookup_local_at(data.path(), "css", &[], &folders, &[], true, &[]).expect("lookup");
        assert!(indexed.hit.is_some());
        assert!(!indexed.index_pending);

        let shallow =
            lookup_local_at(data.path(), "css", &[], &folders, &[], false, &[]).expect("lookup");
        assert!(shallow.hit.is_none());
    }

    #[test]
    fn reuses_saved_preview_and_checks_the_current_companion() {
        let directory = temp_dir();
        let data = temp_dir();
        let mdx = copy_fixture(&v2_mdx(), directory.path(), "cached.mdx");
        let key = canonical_or_original(&mdx);
        let (stamp, identity) = scan_version(&key).expect("file version");
        let identity = identity.expect("file identity");
        let metadata = ScanMetadata {
            title: "Saved metadata".to_owned(),
            entries: 13,
            has_script: true,
        };

        let cache = index::DictionaryIndex::open_at(data.path()).expect("index");
        cache
            .save_scan_metadata(&key, stamp, &identity, &metadata)
            .expect("store preview");
        drop(cache);

        copy_fixture(&v2_mdd(), directory.path(), "cached.mdd");
        let reopened = index::DictionaryIndex::open_at(data.path()).expect("reopen");
        let saved = scan_sync(&path_string(&mdx), false, Some(&reopened)).expect("cached scan");
        assert_eq!(saved.sources[0].title, "Saved metadata");
        assert!(saved.sources[0].has_resources);
        assert!(saved.sources[0].has_script);

        fs::copy(redirects_mdx(), &mdx).expect("replace dictionary");
        let refreshed = scan_sync(&path_string(&mdx), false, Some(&reopened)).expect("fresh scan");
        assert_ne!(refreshed.sources[0].title, "Saved metadata");
        assert!(!refreshed.sources[0].has_script);
        let (stamp, identity) = scan_version(&key).expect("updated version");
        let cached = reopened
            .scan_metadata(&key, stamp, &identity.expect("file identity"))
            .expect("read updated preview")
            .expect("updated preview is cached");
        assert_eq!(cached.title, refreshed.sources[0].title);
        assert_eq!(cached.entries, refreshed.sources[0].entries);
    }

    #[test]
    fn a_dictionary_without_scripts_says_so() {
        let result = scan_sync(&path_string(&redirects_mdx()), false, None).expect("scan");
        assert_eq!(result.sources.len(), 1);
        assert!(!result.sources[0].has_script);
    }

    #[test]
    fn scans_a_single_mdx_file_path() {
        let result = scan_sync(&path_string(&v2_mdx()), false, None).expect("scan");
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        assert_eq!(result.sources.len(), 1);
        assert_eq!(result.sources[0].entries, 14);
    }

    #[test]
    fn reports_a_single_invalid_file_as_an_error_row() {
        let directory = temp_dir();
        let path = directory.path().join("broken.mdx");
        fs::write(&path, corrupt_mdx()).expect("write broken file");
        let result = scan_sync(&path_string(&path), false, None).expect("scan");
        assert!(result.sources.is_empty());
        assert_eq!(result.errors.len(), 1);
        assert_eq!(result.errors[0].code, "corrupt");
    }
}

mod lookup {
    use super::*;
    use crate::dictionary::extract;

    #[test]
    fn css_hit_has_green_red_two_senses_and_an_ipa_line() {
        let result = lookup("css", &[v2_mdx()]);
        assert!(result.failure.is_none());
        let hit = result.hit.expect("css hit");
        assert_eq!(hit.entry.term, "css");
        assert_eq!(hit.entry.phonetics.len(), 1);
        assert!(hit.entry.phonetics[0].ipa.contains("siː"));
        assert_eq!(hit.entry.senses.len(), 1);
        let glosses = &hit.entry.senses[0].glosses;
        assert!(glosses.iter().any(|gloss| {
            gloss.contains("green") && gloss.contains("red") && gloss.contains("style sheet")
        }));
        assert!(glosses.iter().any(|gloss| gloss.contains("presentation")));
        assert_eq!(
            hit.full_entry.expect("full entry").title,
            "Langnext Test Dictionary"
        );
        assert_eq!(result.hits.len(), 1);
    }

    #[test]
    fn dictionary_tab_source_identity() {
        let directory = temp_dir();
        let first = copy_fixture(&v2_mdx(), directory.path(), "one.mdx");
        let second = copy_fixture(&v2_mdx(), directory.path(), "two.mdx");
        let forward = lookup("css", &[first.clone(), second.clone()]);
        let reverse = lookup("css", &[second, first.clone()]);
        assert_eq!(forward.hits.len(), 2);
        assert_eq!(reverse.hits.len(), 2);

        let forward_ids: Vec<&str> = forward
            .hits
            .iter()
            .map(|hit| hit.source_id.as_str())
            .collect();
        let reverse_ids: Vec<&str> = reverse
            .hits
            .iter()
            .map(|hit| hit.source_id.as_str())
            .collect();
        assert_ne!(
            forward_ids[0], forward_ids[1],
            "two copies must not share an id"
        );
        assert_eq!(reverse_ids[0], forward_ids[1]);
        assert_eq!(reverse_ids[1], forward_ids[0]);

        for hit in &forward.hits {
            let reference = hit.full_entry.as_ref().expect("html reference");
            assert_ne!(hit.source_id, reference.dictionary);
            assert!(!hit.source_id.contains("one.mdx") && !hit.source_id.contains("two.mdx"));
            assert_eq!(hit.source_title, "Langnext Test Dictionary");
            let rendered = render_entry_sync(&reference.dictionary, "css", false).expect("render");
            assert!(!rendered.html.is_empty());
        }

        let again = lookup("css", &[first]);
        assert_eq!(again.hits[0].source_id, forward_ids[0]);
    }

    #[test]
    fn dictionary_tab_source_identity_follows_a_link_inside_one_book() {
        let result = lookup("redirect", &[v2_mdx()]);
        let hit = result.hit.expect("redirect hit");
        let source_id = hit.source_id.clone();
        let title = hit.source_title.clone();
        let token = hit.full_entry.expect("html reference").dictionary;
        let index = temp_dir();
        let files = file_list(&[v2_mdx()]);
        index_local_at(index.path(), &files, &[], false).expect("import");
        let indexed = lookup_local_at(index.path(), "redirect", &files, &[], &[], false, &[])
            .expect("indexed lookup");
        assert_eq!(indexed.hit.expect("indexed hit").source_id, source_id);

        let linked = lookup_in_dictionary_sync(&token, "css").expect("in-book lookup");
        let linked_hit = linked.hit.expect("linked hit");
        assert_eq!(linked_hit.entry.term, "css");
        assert_eq!(linked_hit.source_id, source_id);
        assert_eq!(linked_hit.source_title, title);
        let reference = linked_hit.full_entry.expect("html reference");
        assert_ne!(linked_hit.source_id, reference.dictionary);
        let rendered = render_entry_sync(&reference.dictionary, "css", false).expect("render");
        assert!(!rendered.html.is_empty());
        let indexed_link =
            lookup_in_dictionary_at(index.path(), &token, "css").expect("indexed in-book lookup");
        assert_eq!(indexed_link.hit.expect("indexed link").source_id, source_id);
    }

    #[test]
    fn every_enabled_dictionary_that_matches_is_returned() {
        let directory = temp_dir();
        let first = copy_fixture(&v2_mdx(), directory.path(), "one.mdx");
        let second = copy_fixture(&v2_mdx(), directory.path(), "two.mdx");
        let result = lookup_in_directory("css", directory.path());
        assert_eq!(result.hits.len(), 2);
        assert_eq!(
            result.hit.as_ref().map(|hit| hit.entry.term.as_str()),
            Some("css")
        );

        let disabled = lookup_local_sync(
            "css",
            &[],
            &[path_string(directory.path())],
            &[path_string(&second)],
            false,
            &[],
        )
        .expect("lookup");
        assert_eq!(disabled.hits.len(), 1);
        assert_eq!(
            disabled.hits[0]
                .full_entry
                .as_ref()
                .map(|entry| entry.title.as_str()),
            Some("Langnext Test Dictionary")
        );
        assert!(first.exists());
    }

    #[test]
    fn a_missing_key_is_a_miss_without_failure() {
        let result = lookup("absent", &[v2_mdx()]);
        assert!(result.hit.is_none());
        assert!(result.failure.is_none());
    }

    fn summary_glosses(entry: &LocalSummary) -> Vec<String> {
        entry
            .senses
            .iter()
            .flat_map(|sense| sense.glosses.iter().cloned())
            .collect()
    }

    #[test]
    fn mdx_parity_duplicate_records() {
        let empty = temp_dir();
        let result = lookup("dup", &[v2_mdx()]);
        let hit = result.hit.expect("dup hit");
        assert_eq!(hit.entry.term, "dup");
        assert_eq!(
            summary_glosses(&hit.entry),
            ["first duplicate definition", "second duplicate definition"]
        );
        let entry = hit.entry;
        let token = hit.full_entry.expect("dup full entry").dictionary;
        let rendered = render_entry_at(empty.path(), &token, "dup", false).expect("render");
        let first = rendered
            .html
            .find("first duplicate definition")
            .expect("first definition");
        let second = rendered
            .html
            .find("second duplicate definition")
            .expect("second definition");
        assert!(first < second, "record order must be preserved");

        // The indexed path must return the same records in the same order.
        let index = temp_dir();
        index_local_at(index.path(), &file_list(&[v2_mdx()]), &[], false).expect("import");
        let indexed = lookup_local_at(
            index.path(),
            "dup",
            &file_list(&[v2_mdx()]),
            &[],
            &[],
            false,
            &[],
        )
        .expect("indexed lookup");
        let indexed_hit = indexed.hit.expect("indexed dup hit");
        assert_eq!(indexed_hit.entry, entry);
        let indexed_token = indexed_hit
            .full_entry
            .expect("indexed full entry")
            .dictionary;
        let indexed_render =
            render_entry_at(index.path(), &indexed_token, "dup", false).expect("indexed render");
        assert_eq!(indexed_render.html, rendered.html);
    }

    #[test]
    fn mdx_parity_normalized_lookup() {
        let folder = temp_dir();
        let mdx = copy_fixture(&casefold_mdx(), folder.path(), "casefold.mdx");
        let paths = file_list(std::slice::from_ref(&mdx));
        let index = temp_dir();
        index_local_at(index.path(), &paths, &[], false).expect("import");

        let result =
            lookup_local_at(index.path(), "HELLO", &paths, &[], &[], false, &[]).expect("lookup");
        let hit = result.hit.expect("case-insensitive hit");
        assert_eq!(hit.entry.term, "hello");
        assert!(
            summary_glosses(&hit.entry)
                .iter()
                .any(|gloss| gloss.contains("greeting")),
            "{:?}",
            hit.entry.senses
        );
    }

    #[test]
    fn mdx_parity_normalized_lookup_unicode() {
        let folder = temp_dir();
        let mdx = copy_fixture(&casefold_mdx(), folder.path(), "casefold.mdx");
        let paths = file_list(std::slice::from_ref(&mdx));
        let index = temp_dir();
        index_local_at(index.path(), &paths, &[], false).expect("import");

        let composed =
            lookup_local_at(index.path(), "café", &paths, &[], &[], false, &[]).expect("composed");
        let composed_hit = composed.hit.expect("composed hit");
        assert_eq!(composed_hit.entry.term, "café");
        assert!(
            summary_glosses(&composed_hit.entry)
                .iter()
                .any(|gloss| gloss.contains("coffee"))
        );

        // The source stores the composed key; a decomposed query must reach it.
        let decomposed = lookup_local_at(index.path(), "cafe\u{301}", &paths, &[], &[], false, &[])
            .expect("decomposed");
        assert_eq!(
            decomposed.hit.expect("decomposed hit").entry,
            composed_hit.entry
        );

        // Folding does not strip accents.
        let plain =
            lookup_local_at(index.path(), "cafe", &paths, &[], &[], false, &[]).expect("plain");
        let plain_hit = plain.hit.expect("plain hit");
        assert_eq!(plain_hit.entry.term, "cafe");
        assert!(
            !summary_glosses(&plain_hit.entry)
                .iter()
                .any(|gloss| gloss.contains("coffee"))
        );
    }

    #[test]
    fn mdx_parity_normalized_lookup_keeps_explicit_case() {
        let folder = temp_dir();
        let mdx = copy_v2(folder.path());
        let paths = file_list(std::slice::from_ref(&mdx));
        let index = temp_dir();
        index_local_at(index.path(), &paths, &[], false).expect("import");

        let upper = lookup_local_at(index.path(), "Case", &paths, &[], &[], false, &[])
            .expect("case lookup");
        assert_eq!(upper.hit.expect("Case hit").entry.term, "Case");
        assert!(
            lookup_local_at(index.path(), "CASE", &paths, &[], &[], false, &[])
                .expect("upper lookup")
                .hit
                .is_none()
        );
    }

    #[test]
    fn mdx_parity_normalized_lookup_rebuilds_an_old_index() {
        let folder = temp_dir();
        let mdx = copy_fixture(&casefold_mdx(), folder.path(), "casefold.mdx");
        let paths = file_list(std::slice::from_ref(&mdx));
        let index_directory = temp_dir();
        index_local_at(index_directory.path(), &paths, &[], false).expect("import");
        let index = index::DictionaryIndex::open_at(index_directory.path()).expect("index");
        index.expire_lookup_keys().expect("expire keys");
        drop(index);

        let pending = lookup_local_at(
            index_directory.path(),
            "hello",
            &paths,
            &[],
            &[],
            false,
            &[],
        )
        .expect("exact lookup");
        assert!(pending.index_pending);
        assert_eq!(pending.hit.expect("exact hit").entry.term, "hello");
        assert!(
            lookup_local_at(
                index_directory.path(),
                "HELLO",
                &paths,
                &[],
                &[],
                false,
                &[]
            )
            .expect("pending folded lookup")
            .hit
            .is_none()
        );

        let report = index_local_at(index_directory.path(), &paths, &[], false).expect("rebuild");
        assert_eq!(report.indexed, 1);
        let rebuilt = lookup_local_at(
            index_directory.path(),
            "HELLO",
            &paths,
            &[],
            &[],
            false,
            &[],
        )
        .expect("folded lookup");
        assert!(!rebuilt.index_pending);
        assert_eq!(rebuilt.hit.expect("folded hit").entry.term, "hello");
    }

    #[test]
    fn mdx_parity_duplicate_records_keep_readable_records() {
        let index_directory = temp_dir();
        let mdx_path = v2_mdx();
        let mdx = Mdx::try_new_with_limits(&mdx_path, None, true, None, Limits::default())
            .expect("open fixture");
        let spans: Vec<_> = mdx
            .key_spans()
            .filter(|(key, _, _)| *key == b"dup")
            .collect();
        let [(_, first_start, first_end), (_, second_start, second_end)] = spans.as_slice() else {
            panic!("expected two duplicate spans");
        };

        let mut index = index::DictionaryIndex::open_at(index_directory.path()).expect("index");
        let id = index
            .begin_import(
                &mdx_path,
                stamp(&mdx_path).expect("stamp"),
                "Langnext Test Dictionary",
            )
            .expect("begin import");
        // The third span points outside every record block, so it cannot read.
        index
            .write_import(
                id,
                [
                    (&b"dup"[..], *first_start, *first_end),
                    (&b"dup"[..], *second_start, *second_end),
                    (&b"dup"[..], 1_000_000_000_000, None),
                ]
                .into_iter(),
            )
            .expect("write spans");

        let result = lookup_local_at(
            index_directory.path(),
            "dup",
            &file_list(&[v2_mdx()]),
            &[],
            &[],
            false,
            &[],
        )
        .expect("lookup");
        let hit = result.hit.expect("hit");
        assert_eq!(
            summary_glosses(&hit.entry),
            ["first duplicate definition", "second duplicate definition"]
        );
    }

    #[test]
    fn mdx_parity_duplicate_records_redirects() {
        let mixed = lookup("mixed", &[v2_mdx()]).hit.expect("mixed hit");
        assert_eq!(mixed.entry.term, "mixed");
        let mixed_glosses = summary_glosses(&mixed.entry);
        assert_eq!(
            mixed_glosses.first().map(String::as_str),
            Some("mixed first definition")
        );
        assert!(
            mixed_glosses
                .iter()
                .any(|gloss| gloss.contains("presentation"))
        );

        // Two redirect records reach the same target records; each record appears once.
        let twice = lookup("twice", &[v2_mdx()]).hit.expect("twice hit");
        assert_eq!(twice.entry.term, "dup");
        assert_eq!(
            summary_glosses(&twice.entry),
            ["first duplicate definition", "second duplicate definition"]
        );
    }

    #[test]
    fn keys_are_matched_exactly_including_case() {
        let upper = lookup("Case", &[v2_mdx()]);
        let upper_hit = upper.hit.expect("Case hit");
        assert_eq!(upper_hit.entry.term, "Case");
        assert!(upper_hit.entry.senses.is_empty());
        assert!(upper_hit.full_entry.is_some());

        let lower = lookup("case", &[v2_mdx()]);
        let lower_hit = lower.hit.expect("case hit");
        assert_eq!(lower_hit.entry.term, "case");
        assert!(lower_hit.entry.senses[0].glosses[0].contains("lower case"));

        assert!(lookup("CASE", &[v2_mdx()]).hit.is_none());
    }

    #[test]
    fn a_bad_source_does_not_hide_a_later_hit() {
        let missing = temp_dir().path().join("missing.mdx");
        let result = lookup("css", &[missing, v2_mdx()]);
        assert!(result.failure.is_none());
        assert_eq!(result.hit.expect("hit").entry.term, "css");
    }

    #[test]
    fn all_failed_sources_report_the_failure_instead_of_a_miss() {
        let directory = temp_dir();
        let first = directory.path().join("first.mdx");
        let second = directory.path().join("second.mdx");
        let result = lookup("css", &[first, second]);
        assert!(result.hit.is_none());
        assert_eq!(result.failure.as_deref(), Some("open_failed"));
    }

    #[test]
    fn a_missing_configured_directory_is_a_read_failure() {
        let missing = temp_dir().path().join("no-such-directory");
        let result = lookup_local_sync("css", &[], &[path_string(&missing)], &[], false, &[])
            .expect("lookup");
        assert!(result.hit.is_none());
        assert_eq!(result.failure.as_deref(), Some("open_failed"));
    }

    #[test]
    fn redirects_are_followed_inside_one_dictionary() {
        let result = lookup("redirect", &[v2_mdx()]);
        let hit = result.hit.expect("redirect hit");
        assert_eq!(hit.entry.term, "css");
        assert!(
            hit.entry.senses[0]
                .glosses
                .iter()
                .any(|gloss| gloss.contains("green"))
        );
    }

    #[test]
    fn loops_missing_targets_and_too_many_hops_are_misses() {
        for term in ["loop-a", "loop-b", "dangling", "h6"] {
            let result = lookup(term, &[redirects_mdx()]);
            assert!(result.hit.is_none(), "{term} should miss");
            assert!(result.failure.is_none(), "{term}");
        }
        for (term, target) in [("h1", "target"), ("h5", "target")] {
            let hit = lookup(term, &[redirects_mdx()]).hit.expect("redirect hit");
            assert_eq!(hit.entry.term, target);
        }
    }

    #[test]
    fn source_files_are_tried_in_order_before_directories() {
        let directory = temp_dir();
        copy_fixture(&v3_mdx(), directory.path(), "a.mdx");
        copy_fixture(&fixtures().join("engine-v3.mdd"), directory.path(), "a.mdd");
        copy_fixture(&v2_mdx(), directory.path(), "b.mdx");
        copy_fixture(&v2_mdd(), directory.path(), "b.mdd");

        let v3_first = lookup("graphic", &[v3_mdx(), v2_mdx()]);
        assert!(v3_first.hit.expect("hit").entry.senses[0].glosses[0].contains("show a graphic"));

        let v2_first = lookup("graphic", &[v2_mdx(), v3_mdx()]);
        assert_eq!(
            v2_first.hit.expect("hit").entry.senses[0].glosses[0],
            "A graphic entry."
        );

        let directory_hit = lookup_in_directory("graphic", directory.path());
        assert!(
            directory_hit.hit.expect("hit").entry.senses[0].glosses[0].contains("show a graphic")
        );

        let explicit_first = lookup_local_sync(
            "graphic",
            &file_list(&[v2_mdx()]),
            &[path_string(directory.path())],
            &[],
            false,
            &[],
        )
        .expect("lookup");
        assert_eq!(
            explicit_first.hit.expect("hit").entry.senses[0].glosses[0],
            "A graphic entry."
        );
    }

    #[test]
    fn extracts_at_most_twenty_four_unique_lines_of_thousand_characters() {
        let mut html = String::new();
        for index in 0..30 {
            html.push_str(&format!("<p>line {index}</p>"));
        }
        html.push_str("<p>(中高 1/2)</p>");
        let summary = extract::summarize("term", html.as_bytes());
        let glosses = &summary.senses[0].glosses;
        assert_eq!(glosses.len(), 24);
        assert_eq!(glosses[0], "line 0");
        assert_eq!(glosses[23], "line 23");
        assert_eq!(summary.notes, vec!["(中高 1/2)".to_owned()]);

        let long = format!("<p>{}</p>", "a".repeat(1200));
        let summary = extract::summarize("term", long.as_bytes());
        assert_eq!(summary.senses[0].glosses[0].chars().count(), 1000);

        let script = "<p>good</p><script>bad script</script><style>bad style</style>";
        let summary = extract::summarize("term", script.as_bytes());
        assert_eq!(summary.senses[0].glosses, vec!["good".to_owned()]);
    }

    #[test]
    fn a_record_without_readable_text_still_returns_a_full_entry() {
        let result = lookup("Case", &[v2_mdx()]);
        let hit = result.hit.expect("Case hit");
        assert!(hit.entry.senses.is_empty());
        assert!(hit.entry.phonetics.is_empty());
        assert!(hit.full_entry.is_some());
    }
}

mod render {
    use super::*;

    fn rendered(term: &str, include_assets: bool) -> LocalRenderedEntry {
        let token = token_for(term, &[v2_mdx()]);
        render_entry_sync(&token, term, include_assets).expect("render")
    }

    #[test]
    fn css_entry_inlines_the_mdd_stylesheet_and_keeps_safe_markup() {
        let result = rendered("css", true);
        assert!(!result.oversize);
        let html = &result.html;
        assert!(html.contains("<style>"));
        assert!(html.contains("color: green"));
        assert!(html.contains("data:image/png;base64,"));
        assert!(html.contains("data-nsh-action=\"entry\""));
        assert!(html.contains("data-nsh-key=\"graphic\""));
        assert!(html.contains("data-nsh-anchor=\"usage\""));
        assert!(html.contains("<button type=\"button\""));
        assert!(html.contains("data-nsh-action=\"sound\""));
        assert!(html.contains("data-nsh-key=\"%5Caudio%5Chello.wav\""));
        assert!(html.contains(">sound</button>"));
        assert!(!html.contains("sound</a>"));
        assert!(!html.contains("type=\"text/css\""));
        assert!(html.contains("href=\"#local\""));
        assert!(html.contains("<a href=\"nsh-entry:graphic\""));
        assert!(html.contains("nsh-entry:css"));
        assert!(html.contains("<script>alert('no')</script>"));
        assert!(html.contains("onclick=\"alert(1)\""));
        assert!(!html.contains("javascript:"));
        assert!(!html.contains("example.com"));
        assert!(!html.contains("@import"));
        assert!(!html.contains("expression("));
        assert!(html.contains(".injected{color:blue}"));
        assert!(html.contains("Local anchor target."));
    }

    #[test]
    fn a_sound_link_renders_as_a_keyboard_operable_button_with_its_label() {
        let record = br#"<a href="sound://audio/hello.wav" class="pron" id="say" title="Play" type="text/html">sound</a>"#;
        let mut assets = DictionaryResources::new(&[]);
        let html = renderer::render(record, false, &mut assets)
            .expect("render")
            .html;
        assert!(html.starts_with("<button type=\"button\""));
        assert!(html.contains("class=\"pron\""));
        assert!(html.contains("id=\"say\""));
        assert!(html.contains("title=\"Play\""));
        assert!(html.contains("data-nsh-action=\"sound\""));
        assert!(html.contains("data-nsh-key=\"audio%2Fhello.wav\""));
        assert!(html.ends_with("</button>"));
        assert!(!html.contains("href="));
        assert!(!html.contains("type=\"text/html\""));
    }

    #[test]
    fn entry_and_anchor_links_remain_anchors() {
        let record = br##"<a href="entry://css#usage">entry</a><a href="#local">anchor</a><a href="entry://#top">fragment</a><a href="bword://css#usage">bword</a>"##;
        let mut assets = DictionaryResources::new(&[]);
        let html = renderer::render(record, false, &mut assets)
            .expect("render")
            .html;
        assert!(html.contains("<a href=\"nsh-entry:css#usage\""));
        assert!(html.contains("data-nsh-action=\"entry\""));
        assert!(html.contains("data-nsh-key=\"css\""));
        assert!(html.contains("data-nsh-anchor=\"usage\""));
        assert!(html.contains("<a href=\"#local\""));
        assert!(html.contains("data-nsh-anchor=\"local\""));
        assert!(html.contains("data-nsh-anchor=\"top\""));
        assert_eq!(html.matches("data-nsh-action=\"anchor\"").count(), 2);
        assert_eq!(html.matches("data-nsh-key=\"css\"").count(), 2);
        assert!(!html.contains("<button"));
    }
    #[test]
    fn graphic_entry_inlines_images_and_counts_missing_or_oversized_assets() {
        let result = rendered("graphic", true);
        assert!(!result.oversize);
        assert!(result.skipped_assets >= 2);
        assert!(result.html.matches("data:image/png;base64,").count() >= 3);
        assert!(result.html.contains("A graphic entry."));
    }

    #[test]
    fn engine_v3_real_resource_keys_are_inlined() {
        let token = token_for("graphic", &[v3_mdx()]);
        let result = render_entry_sync(&token, "graphic", true).expect("render v3");
        assert!(result.html.contains("data:image/gif"));
        assert!(result.html.contains("data:image/jpeg"));

        let audio = read_resource_sync(&token, "/test.mp3").expect("v3 resource");
        assert!(!audio.is_empty());
    }

    #[test]
    fn asset_free_mode_omits_mdd_styles_and_images() {
        let result = rendered("css", false);
        let html = &result.html;
        assert!(!html.contains("<style>"));
        assert!(!html.contains("data:image/"));
        assert!(html.contains("nsh-entry:css"));
        assert!(html.contains("Local anchor target."));
        assert_eq!(result.skipped_assets, 0);
    }

    #[test]
    fn an_oversized_record_returns_an_explicit_empty_result() {
        let record = vec![b'x'; MAX_FRAGMENT_BYTES + 1024];
        let mut assets = DictionaryResources::new(&[]);
        let result = renderer::render(&record, false, &mut assets).expect("render");
        assert!(result.oversize);
        assert!(result.html.is_empty());
    }

    #[test]
    fn unknown_and_stale_references_are_rejected() {
        assert_eq!(
            render_entry_sync("not-a-token", "css", false).unwrap_err(),
            "missing"
        );

        let directory = temp_dir();
        let path = copy_v2(directory.path());
        let token = issue_reference(&path).expect("reference");
        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open fixture");
        std::io::Write::write_all(&mut file, b" ").expect("change fixture");
        drop(file);
        assert_eq!(
            lookup_in_dictionary_sync(&token, "css").unwrap_err(),
            "stale_reference"
        );

        // A stale token is discarded on first rejection; a token issued after
        // the change must also be rejected once the file changes again.
        let token = issue_reference(&path).expect("reference");
        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open fixture");
        std::io::Write::write_all(&mut file, b" ").expect("change fixture");
        drop(file);
        assert_eq!(
            render_entry_sync(&token, "css", false).unwrap_err(),
            "stale_reference"
        );
    }

    #[test]
    fn a_companion_mdd_added_after_the_first_lookup_is_used() {
        let directory = temp_dir();
        let mdx = copy_fixture(&v2_mdx(), directory.path(), "langnext-v2.mdx");
        let token = issue_reference(&mdx).expect("reference");
        let without = render_entry_sync(&token, "css", true).expect("render without mdd");
        assert!(without.html.contains(".injected{color:blue}"));
        assert!(!without.html.contains("color: green"));
        // The stylesheet link is a missing asset until the MDD appears.
        assert_eq!(without.skipped_assets, 1);

        copy_fixture(&v2_mdd(), directory.path(), "langnext-v2.mdd");
        let with = render_entry_sync(&token, "css", true).expect("render with mdd");
        assert!(with.html.contains("<style>"));
        assert!(with.html.contains("data:image/png;base64,"));
    }

    #[test]
    fn a_stylesheet_beside_the_dictionary_and_inline_style_are_kept() {
        let directory = temp_dir();
        let mdx = directory.path().join("test.mdx");
        fs::write(
            directory.path().join("nlwk.css"),
            b".each_first{color:#ffffff;background:#0072c6}",
        )
        .expect("css");
        let record = b"<link rel=\"stylesheet\" href=\"nlwk.css\"><div class=\"each_first\" style=\"display:block\">tab</div><div style=\"display:none\">hidden</div><div style=\"background:url(javascript:alert(1))\">x</div><style>body{font-family:Georgia}</style>";
        let mut assets = DictionaryResources::new(&[]).for_dictionary(&mdx);
        let result = renderer::render(record, true, &mut assets).expect("render");
        assert!(result.html.contains(".each_first{color:#ffffff"));
        assert!(result.html.contains("style=\"display:block\""));
        assert!(result.html.contains("style=\"display:none\""));
        assert!(result.html.contains("font-family:Georgia"));
        assert!(!result.html.contains("javascript:"));
        assert!(!result.html.contains("<script"));

        let escape = b"<link rel=\"stylesheet\" href=\"../nlwk.css\">";
        let mut assets = DictionaryResources::new(&[]).for_dictionary(&mdx);
        let escaped = renderer::render(escape, true, &mut assets).expect("render");
        assert!(!escaped.html.contains(".each_first"));
    }

    #[test]
    fn a_dictionary_defined_tag_keeps_its_structure() {
        let record = b"<div class=\"n_c\"><dct><span class=\"en\">hello</span><span class=\"cn\">\xe4\xbd\xa0\xe5\xa5\xbd</span></dct><ct><span class=\"en\">hi</span></ct></div>";
        let mut assets = DictionaryResources::new(&[]);
        let html = renderer::render(record, false, &mut assets)
            .expect("render")
            .html;
        assert!(html.contains("<dct>"));
        assert!(html.contains("</dct>"));
        assert!(html.contains("<ct>"));
        assert!(html.contains("class=\"en\""));

        let legacy = b"<font color=\"#ff0000\" size=\"2\"><table border=\"1\" cellpadding=\"2\"><tr><td width=\"40\">x</td></tr></table></font>";
        let mut assets = DictionaryResources::new(&[]);
        let kept = renderer::render(legacy, false, &mut assets)
            .expect("render")
            .html;
        assert!(kept.contains("color=\"#ff0000\""));
        assert!(kept.contains("cellpadding=\"2\""));
        assert!(kept.contains("width=\"40\""));

        let broken = b"<plaintext><b>gone</b>";
        let mut assets = DictionaryResources::new(&[]);
        let dropped = renderer::render(broken, false, &mut assets)
            .expect("render")
            .html;
        assert!(!dropped.contains("<plaintext"));
    }

    #[test]
    fn a_script_beside_the_dictionary_is_inlined_and_handlers_stay() {
        let directory = temp_dir();
        let mdx = directory.path().join("test.mdx");
        fs::write(
            directory.path().join("tabs.js"),
            b"function js_display(s,num){return num;}",
        )
        .expect("script");
        fs::write(directory.path().join("bad.js"), b"a</script><b>").expect("bad script");
        let record = b"<script src=\"tabs.js\"></script><div onclick=\"js_display(this,0)\">tab</div><script src=\"https://example.com/x.js\"></script>";
        let mut assets = DictionaryResources::new(&[]).for_dictionary(&mdx);
        let result = renderer::render(record, true, &mut assets).expect("render");
        assert!(result.html.contains("function js_display"));
        assert!(result.html.contains("onclick=\"js_display(this,0)\""));
        assert!(!result.html.contains("example.com"));

        let breakout = b"<script src=\"bad.js\"></script>";
        let mut assets = DictionaryResources::new(&[]).for_dictionary(&mdx);
        let broken = renderer::render(breakout, true, &mut assets).expect("render");
        // The closer is escaped, so the element the script builds stays text.
        assert!(broken.html.contains("<\\/script>"));
        assert_eq!(broken.html.matches("</script>").count(), 1);
    }
}

mod reads_mdd_audio_bytes {
    use super::*;

    #[test]
    fn reads_the_wav_fixture_as_encoded_bytes() {
        let token = token_for("css", &[v2_mdx()]);
        let bytes = read_resource_sync(&token, "\\audio\\hello.wav").expect("wav");
        assert!(bytes.len() > 44);
        assert!(bytes.starts_with(b"RIFF"));
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(u16::from_le_bytes([bytes[20], bytes[21]]), 1, "PCM");
        assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 1, "mono");
        assert_eq!(
            u32::from_le_bytes(bytes[24..28].try_into().expect("sample rate")),
            8000
        );
        assert_eq!(u16::from_le_bytes([bytes[34], bytes[35]]), 16, "16-bit");
        let data_len = u32::from_le_bytes(bytes[40..44].try_into().expect("data size")) as usize;
        assert_eq!(data_len, bytes.len() - 44);
        assert!(
            (800..=1600).contains(&data_len),
            "0.05-0.1 s of mono 16-bit audio at 8 kHz"
        );
        let (samples, _) = bytes[44..].as_chunks::<2>();
        assert!(
            samples
                .iter()
                .any(|sample| i16::from_le_bytes(*sample) != 0),
            "the fixture must contain non-zero samples"
        );
    }

    #[test]
    fn reads_audio_from_a_numbered_mdd_when_the_primary_archive_lacks_it() {
        let directory = temp_dir();
        let mdx = copy_fixture(&v2_mdx(), directory.path(), "split.mdx");
        copy_fixture(
            &v3_mdx().with_extension("mdd"),
            directory.path(),
            "split.mdd",
        );
        copy_fixture(&v2_mdd(), directory.path(), "split.2.mdd");
        let token = token_for("css", &[mdx]);

        let bytes = read_resource_sync(&token, "audio/hello.wav").expect("audio in split.2.mdd");
        assert!(bytes.starts_with(b"RIFF"));
        assert_eq!(
            read_resource_sync(&token, "audio/missing.wav").unwrap_err(),
            "missing"
        );
    }

    #[test]
    fn unknown_sources_and_missing_keys_are_rejected() {
        assert_eq!(
            read_resource_sync("not-a-token", "\\audio\\hello.wav").unwrap_err(),
            "missing"
        );
        let token = token_for("css", &[v2_mdx()]);
        assert_eq!(
            read_resource_sync(&token, "\\audio\\missing.wav").unwrap_err(),
            "missing"
        );
    }

    #[test]
    fn the_eight_mib_resource_guard_rejects_an_oversized_length() {
        assert!(ensure_resource_size(MAX_RESOURCE_BYTES).is_ok());
        assert_eq!(
            ensure_resource_size(MAX_RESOURCE_BYTES + 1).unwrap_err(),
            "too_large"
        );
    }
}

mod mdx_parity_resources {
    use super::*;
    use base64::Engine as _;

    fn volume_mdx() -> PathBuf {
        fixtures().join("resources-v2.mdx")
    }

    fn volume_part(part: u8) -> PathBuf {
        fixtures().join(format!("resources-v2.{part}.mdd"))
    }

    fn copy_volumes(directory: &Path) -> PathBuf {
        let mdx = copy_fixture(&volume_mdx(), directory, "resources-v2.mdx");
        copy_fixture(
            &fixtures().join("resources-v2.mdd"),
            directory,
            "resources-v2.mdd",
        );
        copy_fixture(&volume_part(1), directory, "resources-v2.1.mdd");
        copy_fixture(&volume_part(2), directory, "resources-v2.2.mdd");
        mdx
    }

    #[test]
    fn mdx_parity_resource_resolution_prefers_a_loose_file() {
        let directory = temp_dir();
        let mdx = copy_volumes(directory.path());
        fs::write(directory.path().join("loose.css"), b".loose{color:red}").expect("sibling css");
        let token = issue_reference(&mdx).expect("reference");
        let rendered = render_entry_sync(&token, "loose", true).expect("render");
        assert!(rendered.html.contains("color:red"), "{}", rendered.html);
        assert!(!rendered.html.contains("color:blue"), "{}", rendered.html);
    }

    #[test]
    fn mdx_parity_resource_resolution_skips_a_corrupt_primary() {
        let directory = temp_dir();
        let mdx = copy_volumes(directory.path());
        fs::write(directory.path().join("resources-v2.mdd"), corrupt_mdx())
            .expect("corrupt primary");
        let token = issue_reference(&mdx).expect("reference");
        let rendered = render_entry_sync(&token, "volumes", true).expect("render");
        assert!(rendered.html.contains(".volume{color:green}"));
        assert!(rendered.html.contains("data:image/png;base64,"));
        assert!(read_resource_sync(&token, "img/one.png").is_ok());
        assert_eq!(
            read_resource_sync(&token, "img/two.png").unwrap_err(),
            "corrupt"
        );
    }

    #[test]
    fn mdx_parity_resource_resolution_uses_a_single_numbered_volume() {
        let directory = temp_dir();
        let mdx = copy_fixture(&volume_mdx(), directory.path(), "resources-v2.mdx");
        copy_fixture(&volume_part(1), directory.path(), "resources-v2.1.mdd");
        let token = issue_reference(&mdx).expect("reference");
        let rendered = render_entry_sync(&token, "only-numbered", true).expect("render");
        assert!(rendered.html.contains("data:image/png;base64,"));
        let bytes = read_resource_sync(&token, "img/one.png").expect("volume");
        assert!(bytes.starts_with(b"\x89PNG"));

        let scan = scan_sync(&path_string(directory.path()), false, None).expect("scan");
        assert!(scan.sources[0].has_resources);
    }

    #[test]
    fn mdx_parity_resource_resolution_ignores_another_dictionary() {
        let directory = temp_dir();
        let mdx = copy_fixture(&volume_mdx(), directory.path(), "resources-v2.mdx");
        copy_fixture(&volume_part(1), directory.path(), "resources-v2.1.mdd");
        let other = copy_fixture(&volume_mdx(), directory.path(), "other-resources.mdx");
        copy_fixture(
            &fixtures().join("other-resources.1.mdd"),
            directory.path(),
            "other-resources.1.mdd",
        );

        let token = issue_reference(&mdx).expect("reference");
        let other_token = issue_reference(&other).expect("other reference");
        let ours = read_resource_sync(&token, "img/one.png").expect("ours");
        let theirs = read_resource_sync(&other_token, "img/one.png").expect("theirs");
        assert_ne!(ours, theirs);

        let rendered = render_entry_sync(&token, "only-numbered", true).expect("render");
        let ours_inline = base64::engine::general_purpose::STANDARD.encode(&ours);
        let theirs_inline = base64::engine::general_purpose::STANDARD.encode(&theirs);
        assert!(rendered.html.contains(&ours_inline));
        assert!(!rendered.html.contains(&theirs_inline));
    }

    #[test]
    fn mdx_parity_loose_resources_beside_the_dictionary() {
        let directory = temp_dir();
        let mdx = copy_volumes(directory.path());
        fs::write(directory.path().join("loose.css"), b".loose{color:red}").expect("sibling css");
        let token = issue_reference(&mdx).expect("reference");
        let rendered = render_entry_sync(&token, "loose", true).expect("render");
        assert!(rendered.html.contains("color:red"), "{}", rendered.html);
    }

    #[test]
    fn mdx_parity_loose_resources_resolve_from_the_dictionary_folder() {
        let directory = temp_dir();
        let ours = copy_volumes(directory.path());
        let theirs = copy_fixture(&v2_mdx(), directory.path(), "langnext-v2.mdx");
        copy_fixture(&v2_mdd(), directory.path(), "langnext-v2.mdd");
        // GoldenDict-ng resolves loose files from the MDX folder, local first.
        let shared = directory.path().join("img");
        fs::create_dir_all(&shared).expect("shared folder");
        fs::write(shared.join("own-loose.png"), PNG_1X1).expect("own image");
        fs::write(shared.join("foreign-loose.png"), PNG_1X1).expect("shared image");

        let ours_token = issue_reference(&ours).expect("reference");
        let theirs_token = issue_reference(&theirs).expect("other reference");
        let ours_file = read_resource_sync(&ours_token, "img/foreign-loose.png").expect("owner");
        let theirs_file =
            read_resource_sync(&theirs_token, "img/foreign-loose.png").expect("other");
        assert_eq!(ours_file, theirs_file);

        let rendered = render_entry_sync(&ours_token, "loose-ownership", true).expect("render");
        assert!(
            rendered.html.contains("id=\"own-loose\""),
            "{}",
            rendered.html
        );
        assert!(
            rendered.html.contains("id=\"foreign-loose\""),
            "{}",
            rendered.html
        );
    }

    #[test]
    fn mdx_parity_resource_redirects() {
        let directory = temp_dir();
        let mdx = copy_volumes(directory.path());
        let token = issue_reference(&mdx).expect("reference");

        let target = read_resource_sync(&token, "img/one.png").expect("target");
        let redirected =
            read_resource_sync(&token, "redirect/alias.png").expect("redirected resource");
        assert_eq!(redirected, target);

        let same_archive =
            read_resource_sync(&token, "redirect/alias-two.png").expect("same-archive redirect");
        assert!(same_archive.starts_with(b"\x89PNG"));

        assert_eq!(
            read_resource_sync(&token, "redirect/missing.png").unwrap_err(),
            "missing"
        );
        assert_eq!(
            read_resource_sync(&token, "redirect/loop-a.png").unwrap_err(),
            "corrupt"
        );

        let rendered = render_entry_sync(&token, "redirect", true).expect("render");
        assert!(rendered.html.contains("data:image/png;base64,"));
    }

    #[test]
    fn mdx_parity_resource_resolution() {
        let directory = temp_dir();
        let mdx = copy_volumes(directory.path());
        let token = issue_reference(&mdx).expect("reference");
        let rendered = render_entry_sync(&token, "volumes", true).expect("render");
        assert!(
            rendered.html.contains(".volume{color:green}"),
            "{}",
            rendered.html
        );
        assert_eq!(
            rendered.html.matches("data:image/png;base64,").count(),
            2,
            "{}",
            rendered.html
        );

        // A direct read returns the same bytes the render inlined.
        let bytes = read_resource_sync(&token, "img/one.png").expect("numbered resource");
        assert!(bytes.starts_with(b"\x89PNG"));
        let inline = base64::engine::general_purpose::STANDARD.encode(&bytes);
        assert!(rendered.html.contains(&inline), "{}", rendered.html);
    }
}

mod companion_mdd_failure {
    use super::*;

    fn invalid_mdd_bytes() -> Vec<u8> {
        // A plausible header size with a checksum that cannot match.
        corrupt_mdx()
    }

    fn copy_v2_with_mdd(directory: &Path, mdd: &[u8]) -> PathBuf {
        let mdx = copy_fixture(&v2_mdx(), directory, "langnext-v2.mdx");
        fs::write(directory.join("langnext-v2.mdd"), mdd).expect("write companion mdd");
        mdx
    }

    #[test]
    fn a_corrupt_companion_mdd_does_not_block_lookup_or_text_rendering() {
        let directory = temp_dir();
        let mdx = copy_v2_with_mdd(directory.path(), &invalid_mdd_bytes());

        let result = lookup("css", &[mdx]);
        assert!(result.failure.is_none());
        let hit = result.hit.expect("css hit");
        assert!(hit.full_entry.is_some());
        let token = hit.full_entry.expect("full entry").dictionary;

        let with_assets = render_entry_sync(&token, "css", true).expect("asset render");
        assert!(!with_assets.oversize);
        assert!(
            with_assets
                .html
                .contains("a style sheet language used to set text green or red")
        );
        // The broken MDD contributes no stylesheet; the record's own style stays.
        assert!(!with_assets.html.contains("color: green"));
        assert!(with_assets.html.contains(".injected{color:blue}"));
        assert!(!with_assets.html.contains("data:image/"));
        assert!(with_assets.skipped_assets >= 1);

        let without_assets = render_entry_sync(&token, "css", false).expect("plain render");
        assert!(
            without_assets
                .html
                .contains("a style sheet language used to set text green or red")
        );
        assert_eq!(without_assets.skipped_assets, 0);

        assert_eq!(
            read_resource_sync(&token, "\\audio\\hello.wav").unwrap_err(),
            "corrupt"
        );
    }

    #[test]
    fn an_mdd_that_fails_to_open_is_a_resource_error_not_a_miss() {
        let directory = temp_dir();
        let mut oversized_header = u32::try_from(MAX_HEADER_BYTES + 1)
            .expect("fits")
            .to_be_bytes()
            .to_vec();
        oversized_header.extend_from_slice(&[0u8; 16]);
        let mdx = copy_v2_with_mdd(directory.path(), &oversized_header);

        let token = token_for("css", &[mdx]);
        let rendered = render_entry_sync(&token, "css", true).expect("asset render");
        assert!(rendered.html.contains("style sheet language"));
        assert!(!rendered.html.contains("color: green"));
        assert_eq!(
            read_resource_sync(&token, "\\audio\\hello.wav").unwrap_err(),
            "too_large"
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_locked_companion_mdd_is_an_open_failure() {
        use std::os::windows::fs::OpenOptionsExt;

        let directory = temp_dir();
        let mdx = copy_fixture(&v2_mdx(), directory.path(), "langnext-v2.mdx");
        copy_fixture(&v2_mdd(), directory.path(), "langnext-v2.mdd");
        // No sharing: the parser cannot open the MDD while the lock is held.
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(directory.path().join("langnext-v2.mdd"))
            .expect("lock mdd");

        let result = lookup("css", &[mdx]);
        assert!(result.failure.is_none());
        let token = result
            .hit
            .expect("css hit")
            .full_entry
            .expect("full entry")
            .dictionary;
        let rendered = render_entry_sync(&token, "css", true).expect("asset render");
        assert!(rendered.html.contains("style sheet language"));
        assert!(!rendered.html.contains("color: green"));
        assert_eq!(
            read_resource_sync(&token, "\\audio\\hello.wav").unwrap_err(),
            "open_failed"
        );
        drop(lock);
    }
}
mod sources_available {
    use super::*;

    #[test]
    fn reports_availability_without_reopening_a_parser() {
        let empty = temp_dir();
        assert!(!sources_available_sync(&[], &[], false));
        assert!(!sources_available_sync(
            &[path_string(&temp_dir().path().join("missing.mdx"))],
            &[],
            false,
        ));
        assert!(sources_available_sync(
            &[path_string(&v2_mdx())],
            &[],
            false
        ));
        assert!(sources_available_sync(
            &[],
            &[path_string(&fixtures())],
            false
        ));

        let directory = temp_dir();
        fs::write(directory.path().join("notes.txt"), b"not a dictionary").expect("write");
        assert!(!sources_available_sync(
            &[],
            &[path_string(directory.path())],
            false,
        ));
        assert!(!sources_available_sync(
            &[],
            &[path_string(empty.path())],
            false
        ));
    }
}

mod hardening {
    use super::*;

    fn read_file(path: &Path) -> Vec<u8> {
        fs::read(path).expect("read fixture")
    }

    fn write_file(path: &Path, bytes: &[u8]) {
        fs::write(path, bytes).expect("write fixture");
    }

    fn key_section_offset(bytes: &[u8]) -> usize {
        let header_size = u32::from_be_bytes(bytes[..4].try_into().expect("header size"));
        4 + header_size as usize + 4
    }

    fn record_section_offset(bytes: &[u8]) -> usize {
        let key_offset = key_section_offset(bytes);
        let info_size = u64::from_be_bytes(
            bytes[key_offset + 24..key_offset + 32]
                .try_into()
                .expect("info size"),
        ) as usize;
        let key_size = u64::from_be_bytes(
            bytes[key_offset + 32..key_offset + 40]
                .try_into()
                .expect("key size"),
        ) as usize;
        key_offset + 40 + 4 + info_size + key_size
    }

    fn expect_lookup_error(path: &Path) {
        let outcome = catch_unwind(AssertUnwindSafe(|| {
            Mdx::try_new_with_limits(path, None, false, None, reader_limits())
                .and_then(|mdx| mdx.lookup("css"))
        }));
        assert!(
            matches!(outcome, Ok(Err(_))),
            "a damaged file must return an error without panicking"
        );
    }

    #[test]
    fn a_truncated_file_returns_an_error() {
        let directory = temp_dir();
        let path = copy_v2(directory.path());
        let file = fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("open fixture");
        file.set_len(64).expect("truncate fixture");
        expect_lookup_error(&path);
    }

    #[test]
    fn an_oversized_declared_header_returns_a_limit_error() {
        let directory = temp_dir();
        let path = directory.path().join("huge-header.mdx");
        let mut bytes = (u32::try_from(MAX_HEADER_BYTES + 1).expect("fits"))
            .to_be_bytes()
            .to_vec();
        bytes.extend_from_slice(&[0u8; 16]);
        write_file(&path, &bytes);
        expect_lookup_error(&path);
    }

    #[test]
    fn a_bad_header_returns_an_error() {
        let directory = temp_dir();
        let path = directory.path().join("bad-header.mdx");
        write_file(&path, &corrupt_mdx());
        expect_lookup_error(&path);
    }

    #[test]
    fn an_out_of_bounds_key_block_returns_a_limit_error() {
        let directory = temp_dir();
        let path = copy_v2(directory.path());
        let mut bytes = read_file(&path);
        let key_offset = key_section_offset(&bytes);
        bytes[key_offset + 32..key_offset + 40].copy_from_slice(&u64::MAX.to_be_bytes());
        write_file(&path, &bytes);
        expect_lookup_error(&path);
    }

    #[test]
    fn an_oversized_declared_record_block_returns_a_limit_error() {
        let directory = temp_dir();
        let path = copy_v2(directory.path());
        let mut bytes = read_file(&path);
        let record_offset = record_section_offset(&bytes);
        bytes[record_offset + 32..record_offset + 40].copy_from_slice(&u64::MAX.to_be_bytes());
        write_file(&path, &bytes);
        expect_lookup_error(&path);
    }

    #[test]
    fn an_oversized_declared_decompressed_block_returns_a_limit_error() {
        let directory = temp_dir();
        let path = copy_v2(directory.path());
        let mut bytes = read_file(&path);
        let record_offset = record_section_offset(&bytes);
        bytes[record_offset + 40..record_offset + 48].copy_from_slice(&u64::MAX.to_be_bytes());
        write_file(&path, &bytes);
        expect_lookup_error(&path);
    }
}

#[test]
fn limit_messages_map_to_stable_codes() {
    use mdict_analysis::Error as MdictError;

    assert_eq!(
        reader_code(&MdictError::Limit("too many entries".to_owned())),
        code::TOO_MANY_ENTRIES
    );
    assert_eq!(
        reader_code(&MdictError::Limit("key index is too large".to_owned())),
        code::LIMIT
    );
}

mod index_lookup {
    use super::*;

    #[test]
    fn saved_priority_sets_first_lookup_hit_without_adding_an_unconfigured_file() {
        let directory = temp_dir();
        let folder = temp_dir();
        let preferred = copy_fixture(&v3_mdx(), folder.path(), "preferred.mdx");
        let files = file_list(&[v2_mdx()]);
        let folders = [path_string(folder.path())];
        let priority = [path_string(&preferred)];
        let direct = lookup_local_sync("graphic", &files, &folders, &[], false, &priority)
            .expect("priority lookup");
        assert!(
            direct.hit.expect("first hit").entry.senses[0].glosses[0].contains("show a graphic")
        );
        index_local_at(directory.path(), &files, &folders, false).expect("index");
        let indexed = lookup_local_at(
            directory.path(),
            "graphic",
            &files,
            &folders,
            &[],
            false,
            &priority,
        )
        .expect("indexed priority lookup");
        assert!(
            indexed.hit.expect("first hit").entry.senses[0].glosses[0].contains("show a graphic")
        );
        let removed = lookup_local_at(
            directory.path(),
            "graphic",
            &files,
            &[],
            &[],
            false,
            &priority,
        )
        .expect("lookup after removing preferred folder");
        assert_eq!(removed.hits.len(), 1);
        assert_eq!(
            removed.hit.expect("remaining hit").entry.senses[0].glosses[0],
            "A graphic entry."
        );
    }

    fn baseline(term: &str, paths: &[PathBuf], directory: &Path) -> LocalLookup {
        lookup_local_at(directory, term, &file_list(paths), &[], &[], false, &[])
            .expect("baseline lookup")
    }

    #[test]
    fn index_lookup_matches_mdx_and_reports_ready() {
        let empty = temp_dir();
        let index = temp_dir();
        let paths = [v2_mdx()];
        let from_mdx = baseline("css", &paths, empty.path());
        assert!(from_mdx.index_pending);
        let summary = from_mdx.hit.as_ref().expect("baseline hit").entry.clone();

        let report = index_local_at(index.path(), &file_list(&paths), &[], false).expect("import");
        assert_eq!(report.indexed, 1);
        assert_eq!(report.failed, 0);
        let indexed = lookup_local_at(
            index.path(),
            "css",
            &file_list(&paths),
            &[],
            &[],
            false,
            &[],
        )
        .expect("indexed lookup");
        assert!(!indexed.index_pending);
        assert_eq!(indexed.hit.as_ref().expect("indexed hit").entry, summary);

        let statuses =
            index_status_at(index.path(), &file_list(&paths), &[], false).expect("status");
        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].state, "ready");
        assert!(statuses[0].entries > 0);
    }

    #[test]
    fn index_lookup_falls_back_and_reports_pending() {
        let empty = temp_dir();
        let result = baseline("css", &[v2_mdx()], empty.path());
        assert!(result.index_pending);
        assert_eq!(result.hit.as_ref().expect("hit").entry.term, "css");
        let statuses =
            index_status_at(empty.path(), &file_list(&[v2_mdx()]), &[], false).expect("status");
        assert_eq!(statuses[0].state, "missing");
    }

    #[test]
    fn index_render_matches_mdx() {
        let empty = temp_dir();
        let index = temp_dir();
        let paths = [v2_mdx()];
        let from_mdx = baseline("css", &paths, empty.path());
        let baseline_token = from_mdx
            .hit
            .as_ref()
            .and_then(|hit| hit.full_entry.as_ref())
            .expect("baseline token")
            .dictionary
            .clone();
        let baseline_render =
            render_entry_at(empty.path(), &baseline_token, "css", false).expect("baseline render");

        index_local_at(index.path(), &file_list(&paths), &[], false).expect("import");
        let indexed = lookup_local_at(
            index.path(),
            "css",
            &file_list(&paths),
            &[],
            &[],
            false,
            &[],
        )
        .expect("indexed lookup");
        let token = indexed
            .hit
            .and_then(|hit| hit.full_entry)
            .expect("indexed token")
            .dictionary;
        let indexed_render =
            render_entry_at(index.path(), &token, "css", false).expect("indexed render");
        assert_eq!(indexed_render.html, baseline_render.html);
        assert_eq!(indexed_render.oversize, baseline_render.oversize);
        assert_eq!(
            indexed_render.skipped_assets,
            baseline_render.skipped_assets
        );
    }

    #[test]
    fn index_lookup_in_dictionary_and_redirect() {
        let empty = temp_dir();
        let index = temp_dir();
        let paths = [v2_mdx()];
        let redirect = baseline("redirect", &paths, empty.path());
        let redirect_summary = redirect.hit.as_ref().expect("redirect hit").entry.clone();
        index_local_at(index.path(), &file_list(&paths), &[], false).expect("import");
        let indexed = lookup_local_at(
            index.path(),
            "redirect",
            &file_list(&paths),
            &[],
            &[],
            false,
            &[],
        )
        .expect("indexed redirect");
        assert_eq!(
            indexed.hit.as_ref().expect("redirect").entry,
            redirect_summary
        );

        let token = indexed
            .hit
            .and_then(|hit| hit.full_entry)
            .expect("redirect token")
            .dictionary;
        let linked = lookup_in_dictionary_at(index.path(), &token, "css").expect("linked lookup");
        assert_eq!(linked.hit.as_ref().expect("linked hit").entry.term, "css");
        let rendered =
            render_entry_at(index.path(), &token, "graphic", true).expect("linked render");
        assert!(rendered.html.contains("data:image/png;base64,"));
    }

    #[test]
    fn index_api_skips_ready_and_reports_bad_sources() {
        let index = temp_dir();
        let paths = [v2_mdx()];
        let first =
            index_local_at(index.path(), &file_list(&paths), &[], false).expect("first import");
        assert_eq!(first.indexed, 1);
        assert_eq!(first.skipped, 0);
        let second =
            index_local_at(index.path(), &file_list(&paths), &[], false).expect("second import");
        assert_eq!(second.indexed, 0);
        assert_eq!(second.skipped, 1);

        let bad = index.path().join("bad.mdx");
        fs::write(&bad, corrupt_mdx()).expect("write bad mdx");
        let report =
            index_local_at(index.path(), &file_list(&[bad]), &[], false).expect("bad import");
        assert_eq!(report.failed, 1);
    }

    #[test]
    fn classify_local_paths_distinguishes_folders_mdx_and_invalid_targets() {
        let dir = temp_dir();
        let mdx = dir.path().join("dict.mdx");
        let upper_mdx = dir.path().join("UPPER.MDX");
        let mdd = dir.path().join("dict.mdd");
        let txt = dir.path().join("notes.txt");
        let missing = dir.path().join("missing.mdx");

        fs::write(&mdx, b"mdx").expect("write mdx");
        fs::write(&upper_mdx, b"mdx").expect("write upper mdx");
        fs::write(&mdd, b"mdd").expect("write mdd");
        fs::write(&txt, b"txt").expect("write txt");

        let inputs = vec![
            path_string(dir.path()),
            path_string(&mdx),
            path_string(&upper_mdx),
            path_string(&mdd),
            path_string(&txt),
            path_string(&missing),
            "   ".to_owned(),
        ];
        let results = classify_local_paths_sync(&inputs);
        assert_eq!(
            results,
            vec![
                "folder",
                "file",
                "file",
                "unsupported",
                "unsupported",
                "missing",
                "unsupported",
            ]
        );
    }
}
