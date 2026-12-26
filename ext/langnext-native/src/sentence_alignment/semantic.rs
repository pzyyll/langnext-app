use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use fastembed::{
    InitOptionsUserDefined, Pooling, TextEmbedding, TokenizerFiles, UserDefinedEmbeddingModel,
};

use crate::model_files::{
    ModelAssetSpec, all_sizes_match, all_verified, append_chunk, cleanup_partials, finish_asset,
};

use super::{
    SemanticModelAsset, SentenceAlignmentPair,
    matching::{E5_MIN_COSINE, Plan},
};

const MODEL_REVISION: &str = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
const MODEL_DIRECTORY: &str = "sentence-alignment-e5-small-int8-v1";
const INFERENCE_BATCH_SIZE: usize = 8;
const INFERENCE_THREADS: usize = 2;
const EMBEDDING_PREFIX: &str = "query: ";
const MODEL_ERROR: &str = "The semantic alignment model is unavailable.";
const INSTALL_ERROR: &str = "Could not install the semantic alignment model.";

const ASSETS: &[ModelAssetSpec] = &[
    ModelAssetSpec {
        file: "config.json",
        bytes: 658,
        sha256: "cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1",
        url: concat!(
            "https://huggingface.co/Xenova/multilingual-e5-small/resolve/",
            "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
            "/config.json?download=true"
        ),
    },
    ModelAssetSpec {
        file: "special_tokens_map.json",
        bytes: 167,
        sha256: "d05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7",
        url: concat!(
            "https://huggingface.co/Xenova/multilingual-e5-small/resolve/",
            "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
            "/special_tokens_map.json?download=true"
        ),
    },
    ModelAssetSpec {
        file: "tokenizer_config.json",
        bytes: 443,
        sha256: "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b",
        url: concat!(
            "https://huggingface.co/Xenova/multilingual-e5-small/resolve/",
            "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
            "/tokenizer_config.json?download=true"
        ),
    },
    ModelAssetSpec {
        file: "tokenizer.json",
        bytes: 17_082_730,
        sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
        url: concat!(
            "https://huggingface.co/Xenova/multilingual-e5-small/resolve/",
            "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
            "/tokenizer.json?download=true"
        ),
    },
    ModelAssetSpec {
        file: "model_int8.onnx",
        bytes: 118_054_593,
        sha256: "4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c",
        url: concat!(
            "https://huggingface.co/Xenova/multilingual-e5-small/resolve/",
            "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
            "/onnx/model_int8.onnx?download=true"
        ),
    },
];

static RUNTIME: Mutex<Option<(PathBuf, TextEmbedding)>> = Mutex::new(None);

pub(super) fn assets() -> Vec<SemanticModelAsset> {
    let _ = MODEL_REVISION;
    ASSETS
        .iter()
        .enumerate()
        .map(|(id, asset)| SemanticModelAsset {
            id: id as u32,
            bytes: asset.bytes,
            url: asset.url.into(),
        })
        .collect()
}

pub(super) fn directory(root: &Path) -> PathBuf {
    root.join("models").join(MODEL_DIRECTORY)
}

/// Whether every pinned asset is present with its expected size, without reading it.
pub(super) fn ready(directory: &Path) -> bool {
    all_sizes_match(directory, ASSETS)
}

pub(super) fn append(directory: &Path, id: u32, offset: u32, chunk: &[u8]) -> Result<(), String> {
    let asset = ASSETS.get(id as usize).ok_or(INSTALL_ERROR)?;
    append_chunk(directory, asset, offset, chunk, INSTALL_ERROR)
}

pub(super) fn finish(directory: &Path, id: u32) -> Result<(), String> {
    let asset = ASSETS.get(id as usize).ok_or(INSTALL_ERROR)?;
    finish_asset(directory, asset, INSTALL_ERROR)
}

pub(super) fn cleanup(directory: &Path) {
    cleanup_partials(directory, ASSETS);
}

/// Whether every pinned asset is present and matches its digest; reads all of them.
pub(super) fn installed(directory: &Path) -> bool {
    all_verified(directory, ASSETS)
}

/// Loads the runtime; `verified` skips the digest pass a caller just did.
fn load(directory: &Path, verified: bool) -> Result<TextEmbedding, String> {
    if !verified && !installed(directory) {
        return Err(MODEL_ERROR.into());
    }
    let read = |name| fs::read(directory.join(name)).map_err(|_| MODEL_ERROR);
    let model = UserDefinedEmbeddingModel::new(
        read("model_int8.onnx")?,
        TokenizerFiles {
            tokenizer_file: read("tokenizer.json")?,
            config_file: read("config.json")?,
            special_tokens_map_file: read("special_tokens_map.json")?,
            tokenizer_config_file: read("tokenizer_config.json")?,
        },
    )
    .with_pooling(Pooling::Mean);
    if !crate::onnx_runtime::load() {
        return Err(MODEL_ERROR.into());
    }
    let options = crate::paddle_ocr::with_shared_ort_environment(
        InitOptionsUserDefined::default().with_intra_threads(INFERENCE_THREADS),
    );
    TextEmbedding::try_new_from_user_defined(model, options).map_err(|_| MODEL_ERROR.into())
}

fn ensure_runtime<'a>(
    runtime: &'a mut Option<(PathBuf, TextEmbedding)>,
    directory: &Path,
    verified: bool,
) -> Result<&'a mut TextEmbedding, String> {
    if runtime.as_ref().is_none_or(|(path, _)| path != directory) {
        *runtime = Some((directory.to_owned(), load(directory, verified)?));
    }
    runtime
        .as_mut()
        .map(|(_, model)| model)
        .ok_or_else(|| MODEL_ERROR.into())
}

pub(super) fn prepare(directory: &Path) -> bool {
    if !installed(directory) {
        if let Ok(mut runtime) = RUNTIME.lock()
            && runtime.as_ref().is_some_and(|(path, _)| path == directory)
        {
            *runtime = None;
        }
        return false;
    }
    let Ok(mut runtime) = RUNTIME.lock() else {
        return false;
    };
    if let Err(err) = ensure_runtime(&mut runtime, directory, true) {
        log::warn!("Could not prepare the semantic alignment model: {err}");
        return false;
    }
    true
}

/// Drops the prepared runtime so its memory is freed; an alignment in flight finishes first.
///
/// Returns whether a runtime was loaded.
pub(super) fn release() -> bool {
    match RUNTIME.lock() {
        Ok(mut runtime) => runtime.take().is_some(),
        Err(poisoned) => poisoned.into_inner().take().is_some(),
    }
}

pub(super) fn remove(directory: &Path) -> Result<(), String> {
    let mut runtime = RUNTIME.lock().map_err(|_| MODEL_ERROR)?;
    *runtime = None;
    for asset in ASSETS {
        for path in [
            directory.join(asset.file),
            crate::model_files::partial_path(directory, asset),
        ] {
            match fs::remove_file(path) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                Err(_) => return Err("Could not remove the semantic alignment model.".into()),
            }
        }
    }
    Ok(())
}

pub(super) fn align(
    directory: &Path,
    source: &str,
    blocks: &[Option<String>],
) -> Result<Option<Vec<SentenceAlignmentPair>>, String> {
    let Some(plan) = Plan::new(source, blocks) else {
        return Ok(None);
    };
    if !ready(directory) {
        return Ok(None);
    }
    if plan.inputs.is_empty() {
        return Ok(Some(Vec::new()));
    }
    let mut runtime = RUNTIME.lock().map_err(|_| MODEL_ERROR)?;
    let model = ensure_runtime(&mut runtime, directory, false)?;
    let mut embed = |indices: &[usize]| {
        let inputs: Vec<_> = indices
            .iter()
            .map(|&i| format!("{EMBEDDING_PREFIX}{}", plan.inputs[i]))
            .collect();
        model.embed(&inputs, Some(INFERENCE_BATCH_SIZE))
    };
    let embeddings = embed(&(0..plan.span_count).collect::<Vec<_>>()).map_err(|_| MODEL_ERROR)?;
    Ok(Some(plan.pairs(&embeddings, E5_MIN_COSINE, |indices| {
        embed(indices).ok()
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_returns_false_for_missing_assets_without_network() {
        let missing = std::env::temp_dir().join(format!(
            "langnext-missing-alignment-model-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&missing);
        assert!(!prepare(&missing));
        assert_eq!(
            align(&missing, "One sentence.", &[Some("一句话。".into())]).unwrap(),
            None
        );
    }

    #[test]
    #[ignore = "requires the pinned model in LANGNEXT_ALIGNMENT_MODEL_DIR"]
    fn aligns_reported_prose_and_markdown_with_the_real_model() {
        let directory = PathBuf::from(std::env::var_os("LANGNEXT_ALIGNMENT_MODEL_DIR").unwrap());
        assert!(prepare(&directory));
        let sources = [
            "The app sends Anki requests only to `http://127.0.0.1:8765`.",
            "On a complete forward result, select **Add to Anki**.",
            "That press sends the card's source text and its translation.",
            "It does not send history, a back-translation, or another card.",
            "If the source already exists in the chosen deck and note type, Anki does not change it.",
        ];
        let anki = [
            "该应用仅向 http://127.0.0.1:8765 发送 Anki 请求。",
            "在完全正向翻译结果中，请选择 添加到 Anki。",
            "点击该选项将发送该卡片的源文本及其翻译内容。",
            "它不会发送历史记录、反向翻译或其他卡片。",
            "如果源文本在所选牌组和笔记类型中已存在，Anki 不会对其进行修改。",
        ];
        assert_matches(
            &directory,
            &sources.join(" "),
            &[Some(anki.join(""))],
            &sources,
            &anki,
        );

        let quick = [
            "## Quick Translate",
            "Quick Translate runs in a compact floating panel (`420 × 360` points, available even when the main window is hidden) and supports independent multi-preset result cards sharing one source input and language pair:",
            "- **Card order**: Drag a preset card's header, or focus its grip and press the up or down arrow key, to reorder the cards.",
            "Select the header away from its chips and buttons to collapse or expand the card.",
            "The order is saved with the popup's preferences.",
        ];
        let target = [
            "快速翻译",
            "“快速翻译”功能运行在一个紧凑的浮动面板中（420 × 360 点，即使主窗口被隐藏时也可使用），并支持独立的多预设结果卡片共享同一源输入和语言对：",
            "卡片顺序：拖动预设卡片的标题栏，或选中其控制柄并按上下箭头键，即可重新排列卡片顺序。",
            "选中标题栏（避开其中的图标和按钮）可折叠或展开该卡片。",
            "排序顺序将随弹出窗口的偏好设置一同保存。",
        ];
        let source = format!("{}\n\n{}\n\n{}", quick[0], quick[1], quick[2..].join(" "));
        let blocks = [
            Some(target[0].into()),
            Some(target[1].into()),
            Some(target[2..].join("")),
        ];
        assert_matches(&directory, &source, &blocks, &quick, &target);

        let unrelated = align(
            &directory,
            "Pick a book from the shelf.",
            &[Some("今天下午可能会下雨。".into())],
        )
        .unwrap()
        .unwrap();
        assert!(unrelated.is_empty());
    }

    #[test]
    #[ignore = "requires the pinned model in LANGNEXT_ALIGNMENT_MODEL_DIR"]
    fn aligns_a_sentence_wrapped_across_three_lines_with_the_real_model() {
        let directory = PathBuf::from(std::env::var_os("LANGNEXT_ALIGNMENT_MODEL_DIR").unwrap());
        let source = "Cutting-edge intelligence, with speed and\nefficiency for everyday coding and agentic\nworkflows.";
        for target in [
            "尖端智能，兼具速度与效率，适用于日常编码和基于代理的 工作流。",
            "尖端智能，兼具速度与\n效率，适用于日常编码和基于代理的 工作流。",
        ] {
            assert_matches(
                &directory,
                source,
                &[Some(target.into())],
                &[source],
                &[target],
            );
        }
    }

    const FOOTER_SOURCE: &str = concat!(
        "DeepL 折叠行：中性灰「已折叠」徽章与淡灰箭头维持极简克制感，不抢夺已展开引擎的视线焦点；\n",
        "底栏键盘流：底部 + 添加翻译预设 配合快捷键胶囊（↵ 翻译 / Esc 隐藏）微边框与明晰中性灰字色，",
        "界面通透干练、高级耐看。",
    );
    const FOOTER_FIRST: &str = concat!(
        "DeepL Collapsed Row: A neutral gray “Collapsed” badge and a light gray arrow maintain a ",
        "minimalist, understated look without distracting from the expanded translation engine; ",
        "Bottom Bar Keyboard Flow: The “+” button at the bottom for adding translation presets, ",
        "paired with shortcut capsules (↵ to translate / Esc to hide), features subtle borders ",
        "and clear, neutral-gray text.",
    );
    const FOOTER_TAIL: &str =
        "The interface is transparent, streamlined, sophisticated, and visually appealing.";

    #[test]
    #[ignore = "requires the pinned model in LANGNEXT_ALIGNMENT_MODEL_DIR"]
    fn aligns_a_separately_translated_tail_clause_with_the_real_model() {
        let directory = PathBuf::from(std::env::var_os("LANGNEXT_ALIGNMENT_MODEL_DIR").unwrap());
        let target = format!("{FOOTER_FIRST} {FOOTER_TAIL}");
        assert_matches(
            &directory,
            FOOTER_SOURCE,
            &[Some(target.clone())],
            &[FOOTER_SOURCE],
            &[&target],
        );
    }

    #[test]
    #[ignore = "requires the pinned model in LANGNEXT_ALIGNMENT_MODEL_DIR"]
    fn leaves_unsupported_tail_sentences_unmatched_with_the_real_model() {
        let directory = PathBuf::from(std::env::var_os("LANGNEXT_ALIGNMENT_MODEL_DIR").unwrap());
        let cases = [
            vec![Some(format!(
                "{FOOTER_FIRST} The app can also export your translation history."
            ))],
            vec![Some(format!(
                "{FOOTER_FIRST} The interface looks cluttered, feels busy, and is visually distracting."
            ))],
            vec![Some(format!("{FOOTER_FIRST}\n\n{FOOTER_TAIL}"))],
            vec![Some(FOOTER_FIRST.into()), Some(FOOTER_TAIL.into())],
        ];
        for blocks in cases {
            assert_matches(
                &directory,
                FOOTER_SOURCE,
                &blocks,
                &[FOOTER_SOURCE],
                &[FOOTER_FIRST],
            );
        }
    }

    fn assert_matches(
        directory: &Path,
        source: &str,
        blocks: &[Option<String>],
        source_expected: &[&str],
        target_expected: &[&str],
    ) {
        let slice = |text: &str, start: u32, end: u32| {
            let units: Vec<_> = text.encode_utf16().collect();
            String::from_utf16(&units[start as usize..end as usize]).unwrap()
        };
        let actual: Vec<_> = align(directory, source, blocks)
            .unwrap()
            .unwrap()
            .into_iter()
            .map(|pair| {
                (
                    slice(source, pair.source_start, pair.source_end),
                    slice(
                        blocks[pair.target_block_index as usize].as_deref().unwrap(),
                        pair.target_start,
                        pair.target_end,
                    ),
                )
            })
            .collect();
        let expected: Vec<_> = source_expected
            .iter()
            .zip(target_expected)
            .map(|(&s, &t)| (s.to_owned(), t.to_owned()))
            .collect();
        assert_eq!(actual, expected);
    }

    #[test]
    fn releasing_an_unloaded_runtime_keeps_the_slot_empty() {
        assert!(!release());
        assert!(!release());
    }

    #[test]
    fn stores_the_model_under_the_models_directory() {
        let root = Path::new("app-data");
        assert_eq!(
            directory(root),
            root.join("models")
                .join("sentence-alignment-e5-small-int8-v1")
        );
    }

    #[test]
    fn a_missing_model_is_neither_ready_nor_verified() {
        let directory = tempfile::tempdir().expect("temp dir");
        assert!(!ready(directory.path()));
        assert!(!installed(directory.path()));
    }

    #[test]
    fn a_verified_load_still_fails_without_the_files() {
        let directory = tempfile::tempdir().expect("temp dir");
        assert!(load(directory.path(), true).is_err());
        assert!(load(directory.path(), false).is_err());
    }
}

#[test]
fn removes_only_the_pinned_model_and_its_partials() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    fs::write(path.join(ASSETS[0].file), "test").unwrap();
    append(path, 1, 0, &[1]).unwrap();
    fs::write(path.join("other"), "keep").unwrap();
    remove(path).unwrap();
    remove(path).unwrap();
    assert!(path.join("other").exists());
    assert_eq!(fs::read_dir(path).unwrap().count(), 1);
}
