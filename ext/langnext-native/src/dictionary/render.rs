//! Sanitized full-entry rendering with bounded MDD assets.
//!
//! The renderer builds the output itself instead of serializing the parsed
//! tree: only allowlisted elements and attributes can reach the WebView, and
//! only this module adds the typed bridge action attributes.

use base64::Engine;
use cssparser::{CowRcStr, Delimiter, ParseError, Parser, Token};
use ego_tree::NodeRef;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use scraper::{Html, Node};

use super::resource_origin::ImageLinks;
use super::resources::normalize_mdd_key;
use super::{DictionaryResources, LocalRenderedEntry, MAX_ASSET_BYTES, MAX_FRAGMENT_BYTES};

const ENTRY_SCHEME: &str = "entry://";
const BWORD_SCHEME: &str = "bword:";
const SOUND_SCHEME: &str = "sound://";

const KEY_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

const ALLOWED_TAGS: &[&str] = &[
    "abbr",
    "b",
    "bdi",
    "bdo",
    "blockquote",
    "br",
    "caption",
    "center",
    "cite",
    "code",
    "col",
    "colgroup",
    "dd",
    "del",
    "div",
    "dl",
    "dt",
    "em",
    "figcaption",
    "figure",
    "font",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "i",
    "ins",
    "kbd",
    "li",
    "mark",
    "ol",
    "p",
    "pre",
    "q",
    "rb",
    "rp",
    "rt",
    "ruby",
    "s",
    "samp",
    "small",
    "span",
    "strike",
    "strong",
    "sub",
    "sup",
    "button",
    "details",
    "fieldset",
    "input",
    "label",
    "legend",
    "optgroup",
    "option",
    "select",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "u",
    "ul",
    "var",
    "wbr",
];

const VOID_TAGS: &[&str] = &["br", "col", "hr", "input", "wbr"];

const ALLOWED_ATTRIBUTES: &[&str] = &[
    "class",
    "id",
    "title",
    "lang",
    "dir",
    "name",
    "alt",
    // Table and legacy layout attributes: a dictionary that lays its entry out
    // with them loses the layout without them.
    "colspan",
    "rowspan",
    "scope",
    "headers",
    "summary",
    "align",
    "valign",
    "width",
    "height",
    "border",
    "cellpadding",
    "cellspacing",
    "rules",
    "frame",
    "bgcolor",
    "nowrap",
    "hspace",
    "vspace",
    "clear",
    "start",
    "value",
    "label",
    "color",
    "face",
    "size",
];

const SKIP_TAGS: &[&str] = &[
    "applet",
    "audio",
    "base",
    "canvas",
    "dialog",
    "embed",
    "form",
    "frame",
    "frameset",
    "iframe",
    "link",
    "listing",
    "marquee",
    "math",
    "meta",
    "noframes",
    "noscript",
    "object",
    "param",
    "script",
    "slot",
    "source",
    "style",
    "svg",
    "template",
    "plaintext",
    "textarea",
    "title",
    "track",
    "video",
    "xmp",
];

const PASSTHROUGH_TAGS: &[&str] = &["body", "head", "html"];

const BITMAP_DATA_PREFIXES: &[&str] = &[
    "data:image/png",
    "data:image/jpeg",
    "data:image/jpg",
    "data:image/gif",
    "data:image/webp",
    "data:image/bmp",
];

/// Renders one record into the document fragment budget.
#[cfg(test)]
pub(crate) fn render(
    record: &[u8],
    include_assets: bool,
    assets: &mut DictionaryResources<'_>,
) -> Result<LocalRenderedEntry, String> {
    render_variant(record, include_assets, assets, None)
}

fn render_variant(
    record: &[u8],
    include_assets: bool,
    assets: &mut DictionaryResources<'_>,
    mut image_links: Option<&mut ImageLinks>,
) -> Result<LocalRenderedEntry, String> {
    let text = String::from_utf8_lossy(record);
    let initial_key_count = image_links.as_ref().map_or(0, |links| links.keys.len());
    let (html, skipped_assets) =
        render_once(&text, include_assets, assets, image_links.as_deref_mut());
    if html.len() <= MAX_FRAGMENT_BYTES {
        return Ok(LocalRenderedEntry {
            html,
            oversize: false,
            skipped_assets,
        });
    }
    if let Some(links) = image_links {
        links.keys.truncate(initial_key_count);
    }
    let (plain, _) = render_once(&text, false, assets, None);
    if plain.len() <= MAX_FRAGMENT_BYTES {
        return Ok(LocalRenderedEntry {
            html: plain,
            oversize: false,
            skipped_assets: 0,
        });
    }
    Ok(LocalRenderedEntry {
        html: String::new(),
        oversize: true,
        skipped_assets,
    })
}

/// Renders every record of one headword, in record order, into one fragment.
///
/// Each record is parsed on its own so malformed markup in one record cannot
/// absorb the next. The combined fragment keeps the same document budget.
pub(crate) fn render_records(
    records: &[Vec<u8>],
    include_assets: bool,
    assets: &mut DictionaryResources<'_>,
    mut image_links: Option<&mut ImageLinks>,
) -> Result<LocalRenderedEntry, String> {
    let mut html = String::new();
    let mut skipped_assets: u32 = 0;
    for record in records {
        let rendered = render_variant(record, include_assets, assets, image_links.as_deref_mut())?;
        skipped_assets = skipped_assets.saturating_add(rendered.skipped_assets);
        if rendered.oversize {
            return Ok(LocalRenderedEntry {
                html: String::new(),
                oversize: true,
                skipped_assets,
            });
        }
        if rendered.html.is_empty() {
            continue;
        }
        if !html.is_empty() {
            html.push('\n');
        }
        html.push_str(&rendered.html);
        if html.len() > MAX_FRAGMENT_BYTES {
            return Ok(LocalRenderedEntry {
                html: String::new(),
                oversize: true,
                skipped_assets,
            });
        }
    }
    Ok(LocalRenderedEntry {
        html,
        oversize: false,
        skipped_assets,
    })
}

fn render_once(
    text: &str,
    include_assets: bool,
    assets: &mut DictionaryResources<'_>,
    image_links: Option<&mut ImageLinks>,
) -> (String, u32) {
    let html = Html::parse_fragment(text);
    let root = html.tree.root();
    let mut context = RenderContext {
        out: String::new(),
        include_assets,
        assets,
        image_links,
        skipped: 0,
    };
    render_children(root, &mut context);
    (context.out, context.skipped)
}

struct RenderContext<'a, 'b> {
    out: String,
    include_assets: bool,
    assets: &'a mut DictionaryResources<'b>,
    image_links: Option<&'a mut ImageLinks>,
    skipped: u32,
}

impl RenderContext<'_, '_> {
    fn reserve(&self, len: usize) -> bool {
        self.out.len().saturating_add(len) <= MAX_FRAGMENT_BYTES
    }

    fn skip_asset(&mut self) {
        self.skipped = self.skipped.saturating_add(1);
    }
}

fn render_children(node: NodeRef<'_, Node>, context: &mut RenderContext<'_, '_>) {
    for child in node.children() {
        render_node(child, context);
    }
}

fn render_node(node: NodeRef<'_, Node>, context: &mut RenderContext<'_, '_>) {
    match node.value() {
        Node::Text(text) => escape_text(&text.text, &mut context.out),
        Node::Element(element) => render_element(node, element, context),
        _ => {}
    }
}

fn render_element(
    node: NodeRef<'_, Node>,
    element: &scraper::node::Element,
    context: &mut RenderContext<'_, '_>,
) {
    let name = element.name();
    match name {
        "link" => {
            render_stylesheet(element, context);
            return;
        }
        "style" => {
            render_style_element(node, context);
            return;
        }
        "script" => {
            render_script_element(node, element, context);
            return;
        }
        "img" => {
            render_image(element, context);
            return;
        }
        "a" => {
            render_anchor(node, element, context);
            return;
        }
        _ => {}
    }
    if SKIP_TAGS.contains(&name) {
        return;
    }
    if PASSTHROUGH_TAGS.contains(&name) {
        render_children(node, context);
        return;
    }
    if VOID_TAGS.contains(&name) {
        context.out.push('<');
        context.out.push_str(name);
        write_global_attributes(element, context);
        context.out.push('>');
        return;
    }
    // A dictionary may build its layout from its own tags (`<ct>`, `<dct>`),
    // which its stylesheet turns into tables. Unwrap only a name that cannot be
    // an element, so those blocks keep their structure.
    if !ALLOWED_TAGS.contains(&name) && !is_plain_tag_name(name) {
        render_children(node, context);
        return;
    }
    context.out.push('<');
    context.out.push_str(name);
    write_global_attributes(element, context);
    context.out.push('>');
    render_children(node, context);
    context.out.push_str("</");
    context.out.push_str(name);
    context.out.push('>');
}

fn is_plain_tag_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 32
        && bytes[0].is_ascii_alphabetic()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
}

fn render_anchor(
    node: NodeRef<'_, Node>,
    element: &scraper::node::Element,
    context: &mut RenderContext<'_, '_>,
) {
    let action = element
        .attr("href")
        .map(str::trim)
        .filter(|href| !href.is_empty())
        .and_then(|href| classify_link(href, context));
    match action {
        Some(LinkAction::Sound(key)) => {
            // A real button receives Tab focus, and Enter or Space activates
            // the existing bridge action. The source element's type is ignored.
            context.out.push_str("<button");
            write_attribute(&mut context.out, "type", "button");
            write_global_attributes(element, context);
            write_attribute(&mut context.out, "data-nsh-action", "sound");
            write_attribute(&mut context.out, "data-nsh-key", &key);
            context.out.push('>');
            render_children(node, context);
            context.out.push_str("</button>");
        }
        Some(LinkAction::Anchor(anchor)) => {
            context.out.push_str("<a");
            write_global_attributes(element, context);
            write_attribute(&mut context.out, "href", &anchor);
            write_attribute(&mut context.out, "data-nsh-action", "anchor");
            write_attribute(
                &mut context.out,
                "data-nsh-anchor",
                anchor.trim_start_matches('#'),
            );
            context.out.push('>');
            render_children(node, context);
            context.out.push_str("</a>");
        }
        Some(LinkAction::Entry { key, anchor }) => {
            context.out.push_str("<a");
            write_global_attributes(element, context);
            let mut href = format!("nsh-entry:{key}");
            if let Some(anchor) = &anchor {
                href.push('#');
                href.push_str(anchor);
            }
            write_attribute(&mut context.out, "href", &href);
            write_attribute(&mut context.out, "data-nsh-action", "entry");
            write_attribute(&mut context.out, "data-nsh-key", &key);
            if let Some(anchor) = anchor {
                write_attribute(&mut context.out, "data-nsh-anchor", &anchor);
            }
            context.out.push('>');
            render_children(node, context);
            context.out.push_str("</a>");
        }
        None => {
            context.out.push_str("<a");
            write_global_attributes(element, context);
            context.out.push('>');
            render_children(node, context);
            context.out.push_str("</a>");
        }
    }
}

enum LinkAction {
    Anchor(String),
    Entry { key: String, anchor: Option<String> },
    Sound(String),
}

fn classify_link(href: &str, context: &mut RenderContext<'_, '_>) -> Option<LinkAction> {
    if href.starts_with('#') {
        return Some(LinkAction::Anchor(href.to_owned()));
    }
    // An entry scheme without a key is a fragment in the current entry.
    if let Some(rest) = strip_scheme(href, ENTRY_SCHEME)
        && rest.starts_with('#')
    {
        return Some(LinkAction::Anchor(rest.to_owned()));
    }
    if let Some((key, anchor)) = parse_entry_link(href).or_else(|| parse_bword_link(href)) {
        return Some(LinkAction::Entry { key, anchor });
    }
    sound_key(href, context).map(LinkAction::Sound)
}

fn parse_entry_link(href: &str) -> Option<(String, Option<String>)> {
    let rest = strip_scheme(href, ENTRY_SCHEME)?;
    parse_key_anchor(rest)
}

/// GoldenDict bword links name another headword in the same dictionary.
fn parse_bword_link(href: &str) -> Option<(String, Option<String>)> {
    let rest = strip_scheme(href, BWORD_SCHEME)?;
    parse_key_anchor(rest.trim_start_matches('/'))
}

fn parse_key_anchor(rest: &str) -> Option<(String, Option<String>)> {
    let (key, anchor) = match rest.split_once('#') {
        Some((key, anchor)) => (key, Some(anchor)),
        None => (rest, None),
    };
    let key = decode_component(key);
    if key.is_empty() {
        return None;
    }
    let anchor = anchor
        .filter(|anchor| !anchor.is_empty())
        .map(|anchor| encode_component(&decode_component(anchor)));
    Some((encode_component(&key), anchor))
}

fn sound_key(href: &str, context: &mut RenderContext<'_, '_>) -> Option<String> {
    let rest = strip_scheme(href, SOUND_SCHEME)?;
    let key = rest.split('#').next().unwrap_or(rest);
    let key = decode_component(key);
    if key.is_empty() {
        return None;
    }
    let canonical = context.assets.resolve(&key).unwrap_or(key);
    Some(encode_component(&canonical))
}

fn render_stylesheet(element: &scraper::node::Element, context: &mut RenderContext<'_, '_>) {
    if !context.include_assets {
        return;
    }
    let Some(rel) = element.attr("rel") else {
        return;
    };
    if !rel
        .split_whitespace()
        .any(|value| value.eq_ignore_ascii_case("stylesheet"))
    {
        return;
    }
    let Some(href) = element.attr("href") else {
        return;
    };
    let href = decode_component(href.trim());
    if href.is_empty() {
        return;
    }
    let Some(bytes) = context.assets.read_asset(&href) else {
        context.skip_asset();
        return;
    };
    if bytes.len() as u64 > MAX_ASSET_BYTES {
        context.skip_asset();
        return;
    }
    let css = String::from_utf8_lossy(&bytes).into_owned();
    let css = sanitize_css(&css, &href, context);
    if css.trim().is_empty() {
        return;
    }
    if !context.reserve(css.len().saturating_add(15)) {
        context.skip_asset();
        return;
    }
    context.out.push_str("<style>");
    context.out.push_str(&css);
    context.out.push_str("</style>");
}

fn render_style_element(node: NodeRef<'_, Node>, context: &mut RenderContext<'_, '_>) {
    if !context.include_assets {
        return;
    }
    let mut css = String::new();
    for child in node.children() {
        if let Node::Text(text) = child.value() {
            css.push_str(&text.text);
        }
    }
    let css = sanitize_css(&css, "", context);
    if css.trim().is_empty() {
        return;
    }
    if !context.reserve(css.len().saturating_add(15)) {
        context.skip_asset();
        return;
    }
    context.out.push_str("<style>");
    context.out.push_str(&css);
    context.out.push_str("</style>");
}

fn render_script_element(
    node: NodeRef<'_, Node>,
    element: &scraper::node::Element,
    context: &mut RenderContext<'_, '_>,
) {
    if !context.include_assets {
        return;
    }
    let code = if let Some(src) = element.attr("src") {
        let src = decode_component(src.trim());
        if src.is_empty() || has_scheme(&src) || src.starts_with("//") {
            context.skip_asset();
            return;
        }
        let Some(bytes) = context.assets.read_asset(&src) else {
            context.skip_asset();
            return;
        };
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        let mut code = String::new();
        for child in node.children() {
            if let Node::Text(text) = child.value() {
                code.push_str(&text.text);
            }
        }
        code
    };
    if code.trim().is_empty() {
        context.skip_asset();
        return;
    }
    let code = escape_script_end(&code);
    if !context.reserve(code.len().saturating_add(17)) {
        context.skip_asset();
        return;
    }
    context.out.push_str("<script>");
    context.out.push_str(&code);
    context.out.push_str("</script>");
}

/// Keeps a script from closing its own element. `</script` only appears inside a
/// string built as HTML, where `\/` reads the same.
fn escape_script_end(code: &str) -> String {
    let lower = code.to_ascii_lowercase();
    if !lower.contains("</script") {
        return code.to_owned();
    }
    let mut out = String::with_capacity(code.len() + 8);
    let mut rest = code;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(index) = lower.find("</script") else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..index]);
        out.push_str("<\\/");
        out.push_str(&rest[index + 2..index + 8]);
        rest = &rest[index + 8..];
    }
}

fn render_image(element: &scraper::node::Element, context: &mut RenderContext<'_, '_>) {
    if !context.include_assets {
        return;
    }
    let Some(raw_src) = element.attr("src") else {
        return;
    };
    let src = decode_component(raw_src.trim());
    if src.is_empty() {
        return;
    }
    if is_bitmap_data_uri(&src) {
        if !context.reserve(src.len()) {
            context.skip_asset();
            return;
        }
        push_image_start(&mut context.out, &src);
        write_global_attributes(element, context);
        context.out.push('>');
        return;
    }
    if has_scheme(&src) || src.starts_with("//") {
        context.skip_asset();
        return;
    }
    if let Some(links) = &mut context.image_links {
        if let Some(key) = context.assets.resolve(&src) {
            push_image_start(&mut context.out, &links.issue(key));
            write_global_attributes(element, context);
            context.out.push('>');
        } else {
            context.skip_asset();
        }
        return;
    }
    let Some(bytes) = context.assets.read_asset(&src) else {
        context.skip_asset();
        return;
    };
    if bytes.len() as u64 > MAX_ASSET_BYTES {
        context.skip_asset();
        return;
    }
    let Some(mime) = image_mime(&src, &bytes) else {
        context.skip_asset();
        return;
    };
    let encoded_len = base64_len(bytes.len())
        .saturating_add(mime.len())
        .saturating_add(32);
    if !context.reserve(encoded_len) {
        context.skip_asset();
        return;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let data_uri = format!("data:{mime};base64,{encoded}");
    push_image_start(&mut context.out, &data_uri);
    write_global_attributes(element, context);
    context.out.push('>');
}

fn push_image_start(out: &mut String, src: &str) {
    out.push_str("<img");
    write_attribute(out, "src", src);
}

fn write_global_attributes(element: &scraper::node::Element, context: &mut RenderContext<'_, '_>) {
    let tag = element.name();
    let checkbox = tag == "input"
        && element
            .attr("type")
            .is_some_and(|value| value.eq_ignore_ascii_case("checkbox"));
    for (name, value) in element.attrs() {
        if is_event_handler(name) {
            if !value.contains('<') {
                write_attribute(&mut context.out, name, value);
            }
            continue;
        }
        if name.eq_ignore_ascii_case("style") {
            let css = sanitize_css(value, "", context);
            if !css.trim().is_empty() {
                write_attribute(&mut context.out, "style", &css);
            }
            continue;
        }
        let control_attribute = match name {
            "type" | "checked" => checkbox,
            "for" => tag == "label",
            _ => false,
        };
        // A dictionary's own script reads the data attributes it wrote.
        if !control_attribute && !ALLOWED_ATTRIBUTES.contains(&name) && !name.starts_with("data-") {
            continue;
        }
        write_attribute(&mut context.out, name, value);
    }
}

fn is_event_handler(name: &str) -> bool {
    const HANDLERS: &[&str] = &[
        "onclick",
        "ondblclick",
        "onmousedown",
        "onmouseup",
        "onmouseover",
        "onmouseout",
        "onmousemove",
        "onkeydown",
        "onkeyup",
        "onkeypress",
        "onchange",
        "onfocus",
        "onblur",
    ];
    HANDLERS
        .iter()
        .any(|handler| name.eq_ignore_ascii_case(handler))
}

fn write_attribute(out: &mut String, name: &str, value: &str) {
    out.push(' ');
    out.push_str(name);
    out.push_str("=\"");
    escape_attribute(value, out);
    out.push('"');
}

fn escape_text(value: &str, out: &mut String) {
    for character in value.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(character),
        }
    }
}

fn escape_attribute(value: &str, out: &mut String) {
    for character in value.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(character),
        }
    }
}

fn strip_scheme<'a>(value: &'a str, scheme: &str) -> Option<&'a str> {
    let head = value.get(..scheme.len())?;
    if head.eq_ignore_ascii_case(scheme) {
        value.get(scheme.len()..)
    } else {
        None
    }
}

fn has_scheme(value: &str) -> bool {
    let Some(colon) = value.find(':') else {
        return false;
    };
    let head = &value[..colon];
    !head.is_empty()
        && head.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '+' | '-' | '.')
        })
}

fn decode_component(value: &str) -> String {
    percent_decode_str(value).decode_utf8_lossy().into_owned()
}

fn encode_component(value: &str) -> String {
    utf8_percent_encode(value, KEY_ENCODE_SET).to_string()
}

fn is_bitmap_data_uri(value: &str) -> bool {
    BITMAP_DATA_PREFIXES.iter().any(|prefix| {
        value
            .get(..prefix.len())
            .map(|head| head.eq_ignore_ascii_case(prefix))
            .unwrap_or(false)
    })
}

fn base64_len(len: usize) -> usize {
    len.div_ceil(3).saturating_mul(4)
}

fn image_mime(key: &str, bytes: &[u8]) -> Option<&'static str> {
    match extension(key).as_deref() {
        Some("png") => Some("image/png"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        _ => sniff_image(bytes),
    }
}

fn asset_mime(key: &str, bytes: &[u8]) -> Option<&'static str> {
    match extension(key).as_deref() {
        Some("png") => Some("image/png"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        Some("woff") => Some("font/woff"),
        Some("woff2") => Some("font/woff2"),
        Some("ttf") => Some("font/ttf"),
        Some("otf") => Some("font/otf"),
        _ => sniff_image(bytes),
    }
}

fn extension(key: &str) -> Option<String> {
    key.rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
}

pub(super) fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}

// --- CSS sanitizing ----------------------------------------------------------

/// How deep an `@import` chain may go; a cycle stops here too.
const MAX_CSS_IMPORT_DEPTH: usize = 4;

fn sanitize_css(css: &str, css_key: &str, context: &mut RenderContext<'_, '_>) -> String {
    sanitize_css_at(css, css_key, context, 0)
}

/// An `@import` of a stylesheet that ships with the dictionary is inlined, the
/// way the dictionary itself would load it; a remote one is dropped with the
/// network off.
fn sanitize_css_at(
    css: &str,
    css_key: &str,
    context: &mut RenderContext<'_, '_>,
    depth: usize,
) -> String {
    let mut out = String::with_capacity(css.len());
    let mut rest = css;
    while !rest.is_empty() {
        if starts_with_ignore_case(rest, "@import")
            && let Some((end, import)) = parse_css_import(rest)
        {
            if depth < MAX_CSS_IMPORT_DEPTH
                && let Some(import) = import
                && let Some(target) = local_css_key(css_key, &import.target)
                && let Some(bytes) = context.assets.read_asset(&target)
            {
                let nested = String::from_utf8_lossy(&bytes);
                let rules = sanitize_css_at(&nested, &target, context, depth + 1);
                let rule_size = if import.media.is_empty() {
                    rules.len()
                } else {
                    rules.len() + "@media {}".len() + import.media.len()
                };
                if context.reserve(out.len().saturating_add(rule_size)) {
                    if import.media.is_empty() {
                        out.push_str(&rules);
                    } else {
                        out.push_str("@media ");
                        out.push_str(import.media);
                        out.push('{');
                        out.push_str(&rules);
                        out.push('}');
                    }
                } else {
                    context.skip_asset();
                }
            }
            rest = &rest[end..];
            continue;
        }
        if let Some(end) = skip_function(rest, "expression(") {
            rest = &rest[end..];
            continue;
        }
        if starts_with_ignore_case(rest, "javascript:") {
            rest = &rest["javascript:".len()..];
            continue;
        }
        if starts_with_ignore_case(rest, "behavior:")
            || starts_with_ignore_case(rest, "-moz-binding:")
        {
            match rest.find(';') {
                Some(end) => rest = &rest[end + 1..],
                None => rest = "",
            }
            continue;
        }
        if starts_with_ignore_case(rest, "url(")
            && let Some((value, end)) = take_url(rest)
        {
            let replacement = resolve_css_url(value, css_key, context);
            out.push_str(&replacement);
            rest = &rest[end..];
            continue;
        }
        let Some(character) = rest.chars().next() else {
            break;
        };
        out.push(character);
        rest = &rest[character.len_utf8()..];
    }
    out.replace('<', "")
}

fn starts_with_ignore_case(value: &str, prefix: &str) -> bool {
    value
        .get(..prefix.len())
        .map(|head| head.eq_ignore_ascii_case(prefix))
        .unwrap_or(false)
}

fn skip_function(value: &str, prefix: &str) -> Option<usize> {
    if !starts_with_ignore_case(value, prefix) {
        return None;
    }
    let end = value.find(')')?;
    Some(end + 1)
}

fn take_url(input: &str) -> Option<(&str, usize)> {
    let bytes = input.as_bytes();
    let mut index = 4;
    if index >= bytes.len() {
        return None;
    }
    while index < bytes.len() && bytes[index].is_ascii_whitespace() {
        index += 1;
    }
    if index >= bytes.len() {
        return None;
    }
    if bytes[index] == b'"' || bytes[index] == b'\'' {
        let quote = bytes[index];
        let content_start = index + 1;
        let mut cursor = content_start;
        while cursor < bytes.len() && bytes[cursor] != quote {
            cursor += 1;
        }
        if cursor >= bytes.len() {
            return None;
        }
        let content = &input[content_start..cursor];
        cursor += 1;
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        if bytes.get(cursor) != Some(&b')') {
            return None;
        }
        Some((content, cursor + 1))
    } else {
        let content_start = index;
        while index < bytes.len() && bytes[index] != b')' {
            index += 1;
        }
        if index >= bytes.len() {
            return None;
        }
        Some((&input[content_start..index], index + 1))
    }
}

fn resolve_css_url(value: &str, css_key: &str, context: &mut RenderContext<'_, '_>) -> String {
    let value = unquote(value.trim());
    if value.is_empty() {
        return inert_url();
    }
    let lower = value.to_ascii_lowercase();
    if is_bitmap_data_uri(&lower) || lower.starts_with("data:font/") {
        return format!("url(\"{}\")", escape_css_string(value));
    }
    let Some(candidate) = local_css_key(css_key, value) else {
        context.skip_asset();
        return inert_url();
    };
    let Some(bytes) = context.assets.read_asset(&candidate) else {
        context.skip_asset();
        return inert_url();
    };
    if bytes.len() as u64 > MAX_ASSET_BYTES {
        context.skip_asset();
        return inert_url();
    }
    let Some(mime) = asset_mime(&candidate, &bytes) else {
        context.skip_asset();
        return inert_url();
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let replacement = format!("url(\"data:{mime};base64,{encoded}\")");
    if !context.reserve(replacement.len()) {
        context.skip_asset();
        return inert_url();
    }
    replacement
}

struct StylesheetImport<'a> {
    target: CowRcStr<'a>,
    media: &'a str,
}

/// Consumes one import even if it cannot be represented in the inline stylesheet.
fn parse_css_import(css: &str) -> Option<(usize, Option<StylesheetImport<'_>>)> {
    let mut parser = Parser::new(css);
    let Token::AtKeyword(name) = parser.next().ok()? else {
        return None;
    };
    if !name.eq_ignore_ascii_case("import") {
        return None;
    }
    let rule: Result<_, ParseError<()>> = parser.parse_until_after(
        Delimiter::Semicolon | Delimiter::CurlyBracketBlock,
        |prelude| {
            let target = prelude.expect_url_or_string()?;
            let media_start = prelude.position();
            while let Ok(token) = prelude.next() {
                // Inlining must not turn a layer or supports qualifier into an
                // unconditional rule. Only the media list is supported here.
                let unsupported = match token {
                    Token::Ident(name) => name.eq_ignore_ascii_case("layer"),
                    Token::Function(name) => {
                        name.eq_ignore_ascii_case("layer") || name.eq_ignore_ascii_case("supports")
                    }
                    _ => false,
                };
                if unsupported || token.is_parse_error() {
                    return Err(ParseError::unexpected_token());
                }
            }
            Ok(StylesheetImport {
                target,
                media: prelude.slice_from(media_start).trim(),
            })
        },
    );
    Some((parser.position().byte_index(), rule.ok()))
}

fn inert_url() -> String {
    "url(\"data:,\")".to_owned()
}

fn unquote(value: &str) -> &str {
    let bytes = value.as_bytes();
    if bytes.len() >= 2
        && ((bytes[0] == b'"' && bytes[bytes.len() - 1] == b'"')
            || (bytes[0] == b'\'' && bytes[bytes.len() - 1] == b'\''))
    {
        &value[1..value.len() - 1]
    } else {
        value
    }
}

fn escape_css_string(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn local_css_key(css_key: &str, value: &str) -> Option<String> {
    let value = decode_component(value);
    if value.is_empty()
        || has_scheme(&value)
        || value.starts_with("//")
        || value.starts_with("\\\\")
    {
        return None;
    }
    let key = resolve_relative_key(css_key, &value);
    (!key.is_empty()).then_some(key)
}

fn resolve_relative_key(css_key: &str, value: &str) -> String {
    let value = value.split(['?', '#']).next().unwrap_or(value);
    let path = value.replace('\\', "/");
    if path.starts_with('/') {
        return normalize_segments(&path);
    }
    let base = normalize_mdd_key(css_key);
    let directory = match base.rfind('/') {
        Some(index) => &base[..index],
        None => "",
    };
    let joined = if directory.is_empty() {
        path
    } else {
        format!("{directory}/{path}")
    };
    normalize_segments(&joined)
}

fn normalize_segments(path: &str) -> String {
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    segments.join("/")
}
