//! Summary extraction for the dictionary card.
//!
//! Dictionary records are untrusted HTML. This module reads text only: it
//! never copies markup into the summary, and script or style text is ignored.

use ego_tree::NodeRef;
use scraper::{Html, Node};

use super::{LocalPhonetic, LocalSense, LocalSummary, MAX_GLOSS_CHARS, MAX_GLOSSES, MAX_PHONETICS};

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

    let mut glosses = Vec::new();
    collect_glosses(root, &mut glosses);
    if glosses.is_empty() {
        push_lines(&collect_text(root), &mut glosses);
    }

    let senses = if glosses.is_empty() {
        Vec::new()
    } else {
        vec![LocalSense {
            part_of_speech: String::new(),
            glosses,
        }]
    };
    LocalSummary {
        term: term.to_owned(),
        phonetics,
        senses,
    }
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
        if is_phonetic(element) {
            let text = normalize_inline(&collect_text(child));
            if !text.is_empty() && !phonetics.iter().any(|line| line.ipa == text) {
                phonetics.push(LocalPhonetic {
                    label: "IPA".to_owned(),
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

fn is_phonetic(element: &scraper::node::Element) -> bool {
    ["class", "id"].iter().any(|attribute| {
        element
            .attr(attribute)
            .map(|value| {
                let value = value.to_ascii_lowercase();
                value.contains("phonetic") || value.contains("ipa") || value.contains("pron")
            })
            .unwrap_or(false)
    })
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
        if glosses.len() >= MAX_GLOSSES {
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
        if glosses.len() >= MAX_GLOSSES {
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
