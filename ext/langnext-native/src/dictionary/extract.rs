//! Summary extraction for the dictionary card.
//!
//! Dictionary records are untrusted HTML. This module reads text only: it
//! never copies markup into the summary, and script or style text is ignored.

use ego_tree::NodeRef;
use scraper::{Html, Node};

use super::{
    LocalPhonetic, LocalSense, LocalSummary, MAX_GLOSS_CHARS, MAX_GLOSSES, MAX_NOTES, MAX_PHONETICS,
};

const SKIP_TAGS: &[&str] = &[
    "script", "style", "noscript", "template", "title", "textarea",
];

const BLOCK_TAGS: &[&str] = &[
    "address",
    "article",
    "aside",
    "blockquote",
    "caption",
    "dd",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
];

/// Builds the summary shown on the dictionary card.
pub(crate) fn summarize(term: &str, record: &[u8]) -> LocalSummary {
    let html = String::from_utf8_lossy(record);
    let html = Html::parse_fragment(&html);
    let root = html.tree.root();

    let mut phonetics = Vec::new();
    collect_phonetics(root, &mut phonetics);

    let mut raw_lines = Vec::new();
    collect_glosses(root, &mut raw_lines);
    if raw_lines.is_empty() {
        push_lines(&collect_text(root), &mut raw_lines);
    }
    let examples = collect_examples(root);
    let mut skip_lines = Vec::new();
    for (source, translation) in &examples {
        skip_lines.push(normalize_inline(source));
        if let Some(translation) = translation {
            skip_lines.push(normalize_inline(translation));
            skip_lines.push(normalize_inline(&format!("{source} {translation}")));
        }
    }
    let mut notes = Vec::new();
    let lines = clean_summary_lines(term, raw_lines, &mut phonetics, &mut notes, &skip_lines);
    let senses = build_senses(lines, &examples);
    LocalSummary {
        term: term.to_owned(),
        phonetics,
        senses,
        notes,
    }
}

/// Builds one summary from every record a headword stores, in record order.
///
/// Each record is parsed on its own. Phonetics and notes are unique; glosses
/// keep the current summary caps.
pub(crate) fn summarize_records(term: &str, records: &[Vec<u8>]) -> LocalSummary {
    let mut merged = LocalSummary {
        term: term.to_owned(),
        phonetics: Vec::new(),
        senses: Vec::new(),
        notes: Vec::new(),
    };
    let mut glosses = 0;
    for record in records {
        let summary = summarize(term, record);
        for phonetic in summary.phonetics {
            if merged.phonetics.len() >= MAX_PHONETICS {
                break;
            }
            if !merged
                .phonetics
                .iter()
                .any(|existing| existing.ipa == phonetic.ipa)
            {
                merged.phonetics.push(phonetic);
            }
        }
        for mut sense in summary.senses {
            if glosses >= MAX_GLOSSES {
                break;
            }
            sense.glosses.truncate(MAX_GLOSSES - glosses);
            glosses += sense.glosses.len();
            if !sense.glosses.is_empty() {
                merged.senses.push(sense);
            }
        }
        for note in summary.notes {
            if merged.notes.len() >= MAX_NOTES {
                break;
            }
            if !merged.notes.iter().any(|existing| existing == &note) {
                merged.notes.push(note);
            }
        }
    }
    merged
}

fn collect_phonetics(node: NodeRef<'_, Node>, phonetics: &mut Vec<LocalPhonetic>) {
    if phonetics.len() >= MAX_PHONETICS {
        return;
    }
    for child in node.children() {
        let Node::Element(element) = child.value() else {
            continue;
        };
        if SKIP_TAGS.contains(&element.name()) {
            continue;
        }
        if let Some(label) = phonetic_element_label(element) {
            let text = normalize_inline(&collect_text(child));
            if !text.is_empty() && !phonetics.iter().any(|line| line.ipa == text) {
                phonetics.push(LocalPhonetic {
                    label: label.to_owned(),
                    ipa: text,
                });
                if phonetics.len() >= MAX_PHONETICS {
                    return;
                }
            }
        }
        collect_phonetics(child, phonetics);
    }
}

fn phonetic_element_label(element: &scraper::node::Element) -> Option<&'static str> {
    for value in ["class", "id"]
        .iter()
        .filter_map(|attribute| element.attr(attribute))
    {
        let value = value.to_ascii_lowercase();
        if value.contains("pinyin") {
            return Some("拼音");
        }
        if value.contains("phonetic") || value.contains("ipa") || value.contains("pron") {
            return Some("IPA");
        }
    }
    None
}

fn collect_examples(root: NodeRef<'_, Node>) -> Vec<(String, Option<String>)> {
    let mut sources = Vec::new();
    let mut translations = Vec::new();
    collect_example_text(root, &mut sources, &mut translations);
    sources
        .into_iter()
        .enumerate()
        .map(|(index, source)| (source, translations.get(index).cloned()))
        .collect()
}

fn collect_example_text(
    node: NodeRef<'_, Node>,
    sources: &mut Vec<String>,
    translations: &mut Vec<String>,
) {
    for child in node.children() {
        let Node::Element(element) = child.value() else {
            continue;
        };
        if SKIP_TAGS.contains(&element.name()) {
            continue;
        }
        let class = element
            .attr("class")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let is_source = class.ends_with("_zh") || class.contains("example-zh");
        let is_translation = class.ends_with("_en") || class.contains("example-en");
        if is_source || is_translation {
            let text = normalize_inline(&collect_text(child));
            if !text.is_empty() {
                if is_source {
                    sources.push(text);
                } else {
                    translations.push(text);
                }
            }
            continue;
        }
        collect_example_text(child, sources, translations);
    }
}

fn collect_glosses(node: NodeRef<'_, Node>, glosses: &mut Vec<String>) {
    for child in node.children() {
        let Node::Element(element) = child.value() else {
            continue;
        };
        if SKIP_TAGS.contains(&element.name()) {
            continue;
        }
        if BLOCK_TAGS.contains(&element.name()) {
            if has_block_descendant(child) {
                collect_glosses(child, glosses);
            } else {
                push_lines(&collect_text(child), glosses);
            }
        } else {
            collect_glosses(child, glosses);
        }
        if glosses.len() >= MAX_RAW_LINES {
            return;
        }
    }
}

fn has_block_descendant(node: NodeRef<'_, Node>) -> bool {
    for child in node.children() {
        let Node::Element(element) = child.value() else {
            continue;
        };
        if SKIP_TAGS.contains(&element.name()) {
            continue;
        }
        if BLOCK_TAGS.contains(&element.name()) && !collect_text(child).trim().is_empty() {
            return true;
        }
        if has_block_descendant(child) {
            return true;
        }
    }
    false
}

fn collect_text(node: NodeRef<'_, Node>) -> String {
    let mut text = String::new();
    append_text(node, &mut text);
    text
}

fn append_text(node: NodeRef<'_, Node>, text: &mut String) {
    for child in node.children() {
        match child.value() {
            Node::Text(value) => text.push_str(&value.text),
            Node::Element(element) => {
                let name = element.name();
                if SKIP_TAGS.contains(&name) {
                    continue;
                }
                if name == "br" {
                    text.push('\n');
                    continue;
                }
                append_text(child, text);
            }
            _ => {}
        }
    }
}

fn normalize_inline(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn push_lines(text: &str, glosses: &mut Vec<String>) {
    for line in text.lines() {
        if glosses.len() >= MAX_RAW_LINES {
            return;
        }
        let line = normalize_inline(line);
        if line.is_empty() {
            continue;
        }
        let line = line.chars().take(MAX_GLOSS_CHARS).collect::<String>();
        if !glosses.iter().any(|existing| existing == &line) {
            glosses.push(line);
        }
    }
}
const IPA_MARKERS: &[char] = &[
    'ˈ', 'ˌ', 'ə', 'ɪ', 'ʊ', 'ɛ', 'ɔ', 'æ', 'ɑ', 'ɒ', 'ʌ', 'ɜ', 'θ', 'ð', 'ʃ', 'ʒ', 'ŋ', 'ɚ', 'ɝ',
    'ː', 'ʰ', 'ә', '\'',
];

/// Raw lines are bounded before display filtering so metadata after visible
/// glosses is still available.
const MAX_RAW_LINES: usize = 64;

const POS_TAGS: &[&str] = &[
    "interj.",
    "abbr.",
    "adj.",
    "adv.",
    "prep.",
    "pron.",
    "conj.",
    "phr.",
    "aux.",
    "num.",
    "art.",
    "vt.",
    "vi.",
    "n.",
    "v.",
    "拟声词",
    "形容词",
    "副词",
    "介词",
    "连词",
    "代词",
    "数词",
    "量词",
    "助词",
    "叹词",
    "动词",
    "名词",
    "成语",
    "短语",
    "前缀",
    "后缀",
    "缩略语",
    "拟声",
    "动",
    "名",
    "形",
    "副",
    "介",
    "连",
    "代",
    "数",
    "量",
    "助",
    "叹",
];

/// Removes style markers such as `1` from raw record text.
fn strip_style_markers(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '`' {
            let mut end = index + 1;
            while end < chars.len() && chars[end].is_ascii_digit() {
                end += 1;
            }
            if end > index + 1 && end < chars.len() && chars[end] == '`' {
                index = end + 1;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn clean_summary_lines(
    term: &str,
    raw_lines: Vec<String>,
    phonetics: &mut Vec<LocalPhonetic>,
    notes: &mut Vec<String>,
    skip_lines: &[String],
) -> Vec<(String, String)> {
    let mut lines = Vec::new();
    for raw in raw_lines {
        let text = strip_style_markers(&raw);
        let text = extract_line_phonetics(&text, phonetics);
        let text = normalize_inline(&text);
        if text.is_empty() {
            continue;
        }
        if phonetics
            .iter()
            .any(|line| normalize_inline(&line.ipa) == text)
        {
            continue;
        }
        if skip_lines.iter().any(|line| line == &text) {
            continue;
        }
        let (part_of_speech, text) = split_pos(&text);
        let text = collect_frequency_suffix(text.trim(), notes);
        let text = normalize_inline(&text);
        if text.is_empty() && part_of_speech.is_empty() {
            continue;
        }
        if is_frequency_note(&text) {
            if notes.len() < MAX_NOTES && !notes.iter().any(|note| note == &text) {
                notes.push(text);
            }
            continue;
        }
        if text.eq_ignore_ascii_case(term) {
            continue;
        }
        let text = text.chars().take(MAX_GLOSS_CHARS).collect::<String>();
        if lines
            .iter()
            .any(|(_, existing): &(String, String)| existing == &text)
        {
            continue;
        }
        if lines.len() < MAX_GLOSSES {
            lines.push((part_of_speech, text));
        }
    }
    lines
}

fn phonetic_score(text: &str) -> usize {
    text.chars().filter(|ch| IPA_MARKERS.contains(ch)).count()
}

fn phonetic_label(prefix: &[char]) -> &'static str {
    let prefix: String = prefix.iter().collect();
    if prefix.contains('美') {
        "美"
    } else if prefix.contains('英') {
        "英"
    } else {
        "IPA"
    }
}

fn metadata_only(text: &str) -> bool {
    text.trim().chars().all(|ch| {
        ch.is_ascii_digit()
            || ch.is_ascii_whitespace()
            || matches!(ch, '-' | '/' | '(' | ')' | 'K' | 'k' | '英' | '美')
    })
}

fn extract_line_phonetics(line: &str, phonetics: &mut Vec<LocalPhonetic>) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut ranges = Vec::new();
    let mut index = 0;
    while index < chars.len() {
        let close = match chars[index] {
            '[' => ']',
            '/' => '/',
            _ => {
                index += 1;
                continue;
            }
        };
        let Some(relative_end) = chars[index + 1..].iter().position(|ch| *ch == close) else {
            index += 1;
            continue;
        };
        let end = index + 1 + relative_end;
        let content: String = chars[index + 1..end].iter().collect();
        let content = content.trim();
        let outside: String = chars[..index]
            .iter()
            .chain(chars[end + 1..].iter())
            .collect();
        let looks_phonetic = phonetic_score(content) > 0
            || (content.chars().any(|ch| ch.is_ascii_alphabetic()) && metadata_only(&outside));
        if !content.is_empty() && content.chars().count() <= 64 && looks_phonetic {
            let label = phonetic_label(&chars[..index]);
            let ipa = if chars[index] == '[' {
                format!("[{content}]")
            } else {
                format!("/{content}/")
            };
            if phonetics.len() < MAX_PHONETICS
                && !phonetics.iter().any(|existing| existing.ipa == ipa)
            {
                phonetics.push(LocalPhonetic {
                    label: label.to_owned(),
                    ipa,
                });
            }
            ranges.push((index, end));
        }
        index = end + 1;
    }
    if ranges.is_empty() {
        return line.to_owned();
    }
    let mut out = String::with_capacity(line.len());
    let mut cursor = 0;
    for (start, end) in ranges {
        out.extend(chars[cursor..start].iter());
        cursor = end + 1;
    }
    out.extend(chars[cursor..].iter());
    out
}

fn split_pos(text: &str) -> (String, String) {
    let lower = text.to_ascii_lowercase();
    for tag in POS_TAGS {
        if lower.starts_with(tag) {
            let rest = &text[tag.len()..];
            if rest.is_empty() || rest.starts_with(char::is_whitespace) {
                return (text[..tag.len()].to_owned(), rest.trim_start().to_owned());
            }
        }
    }
    (String::new(), text.to_owned())
}

fn collect_frequency_suffix(text: &str, notes: &mut Vec<String>) -> String {
    let mut text = text.trim().to_owned();
    loop {
        let trimmed = text.trim_end();
        let Some(position) = trimmed.rfind("-K") else {
            break;
        };
        let suffix = &trimmed[position + 2..];
        if !suffix.is_empty() && suffix.chars().all(|ch| ch.is_ascii_digit()) {
            let marker = &trimmed[position..];
            if notes.len() < MAX_NOTES && !notes.iter().any(|note| note == marker) {
                notes.push(marker.to_owned());
            }
            text = trimmed[..position].trim_end().to_owned();
        } else {
            break;
        }
    }
    text
}

fn is_frequency_note(text: &str) -> bool {
    let text = text.trim();
    text.starts_with('(')
        && text.ends_with(')')
        && (text.contains('中') || text.contains("COCA") || text.contains("BNC"))
}

fn build_senses(
    lines: Vec<(String, String)>,
    examples: &[(String, Option<String>)],
) -> Vec<LocalSense> {
    let mut senses = Vec::new();
    let mut gloss_count = 0;
    for (part_of_speech, text) in lines {
        if !part_of_speech.is_empty() {
            senses.push(LocalSense {
                part_of_speech,
                glosses: Vec::new(),
                example: None,
                example_translation: None,
            });
        } else if senses.is_empty() {
            senses.push(LocalSense {
                part_of_speech: String::new(),
                glosses: Vec::new(),
                example: None,
                example_translation: None,
            });
        }
        if text.is_empty() || gloss_count >= MAX_GLOSSES {
            continue;
        }
        if let Some(sense) = senses.last_mut() {
            sense.glosses.push(text);
            gloss_count += 1;
        }
    }
    senses.retain(|sense| !sense.glosses.is_empty());
    if let Some(sense) = senses.last_mut() {
        if let Some((source, translation)) = examples.first() {
            sense.example = Some(source.clone());
            sense.example_translation = translation.clone();
        }
        for (source, translation) in examples.iter().skip(1) {
            if sense.glosses.len() >= MAX_GLOSSES {
                break;
            }
            let text = translation.as_ref().map_or_else(
                || source.clone(),
                |translation| format!("{source} {translation}"),
            );
            sense.glosses.push(text);
        }
    }
    senses
}
