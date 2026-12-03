//! Sanitized full-entry rendering with bounded MDD assets.
//!
//! The renderer builds the output itself instead of serializing the parsed
//! tree: only allowlisted elements and attributes can reach the WebView, and
//! only this module adds the typed bridge action attributes.

use std::borrow::Cow;

use base64::Engine;
use cssparser::{CowRcStr, Delimiter, ParseError, Parser, Token};
use ego_tree::NodeRef;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use scraper::{Html, Node};

use super::resource_origin::ResourceLinks;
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
    let mut imports_left = MAX_CSS_IMPORT_READS;
    render_variant(record, include_assets, assets, None, &mut imports_left)
}

fn render_variant(
    record: &[u8],
    include_assets: bool,
    assets: &mut DictionaryResources<'_>,
    mut resource_links: Option<&mut ResourceLinks>,
    imports_left: &mut usize,
) -> Result<LocalRenderedEntry, String> {
    let text = String::from_utf8_lossy(record);
    let initial_key_count = resource_links.as_ref().map_or(0, |links| links.keys.len());
    let (html, skipped_assets) = render_once(
        &text,
        include_assets,
        assets,
        resource_links.as_deref_mut(),
        imports_left,
    );
    if html.len() <= MAX_FRAGMENT_BYTES {
        return Ok(LocalRenderedEntry {
            html,
            oversize: false,
            skipped_assets,
            assets_dropped: false,
        });
    }
    if let Some(links) = resource_links {
        links.keys.truncate(initial_key_count);
    }
    let (plain, _) = render_once(&text, false, assets, None, imports_left);
    if plain.len() <= MAX_FRAGMENT_BYTES {
        return Ok(LocalRenderedEntry {
            html: plain,
            oversize: false,
            skipped_assets: 0,
            assets_dropped: include_assets,
        });
    }
    Ok(LocalRenderedEntry {
        html: String::new(),
        oversize: true,
        skipped_assets,
        assets_dropped: include_assets,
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
    mut resource_links: Option<&mut ResourceLinks>,
) -> Result<LocalRenderedEntry, String> {
    let mut html = String::new();
    let mut skipped_assets: u32 = 0;
    let mut assets_dropped = false;
    let mut imports_left = MAX_CSS_IMPORT_READS;
    for record in records {
        let rendered = render_variant(
            record,
            include_assets,
            assets,
            resource_links.as_deref_mut(),
            &mut imports_left,
        )?;
        skipped_assets = skipped_assets.saturating_add(rendered.skipped_assets);
        assets_dropped |= rendered.assets_dropped;
        if rendered.oversize {
            return Ok(LocalRenderedEntry {
                html: String::new(),
                oversize: true,
                skipped_assets,
                assets_dropped,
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
                assets_dropped,
            });
        }
    }
    Ok(LocalRenderedEntry {
        html,
        oversize: false,
        skipped_assets,
        assets_dropped,
    })
}

fn render_once(
    text: &str,
    include_assets: bool,
    assets: &mut DictionaryResources<'_>,
    resource_links: Option<&mut ResourceLinks>,
    imports_left: &mut usize,
) -> (String, u32) {
    let html = Html::parse_fragment(text);
    let root = html.tree.root();
    let mut context = RenderContext {
        out: String::new(),
        include_assets,
        assets,
        resource_links,
        imports_left,
        skipped: 0,
    };
    render_children(root, &mut context);
    (context.out, context.skipped)
}

struct RenderContext<'a, 'b> {
    out: String,
    include_assets: bool,
    assets: &'a mut DictionaryResources<'b>,
    resource_links: Option<&'a mut ResourceLinks>,
    imports_left: &'a mut usize,
    skipped: u32,
}

impl RenderContext<'_, '_> {
    fn reserve(&self, len: usize) -> bool {
        self.out.len().saturating_add(len) <= MAX_FRAGMENT_BYTES
    }

    fn skip_asset(&mut self) {
        self.skipped = self.skipped.saturating_add(1);
    }

    fn read_css_import(&mut self, key: &str) -> Option<Vec<u8>> {
        let Some(remaining) = self.imports_left.checked_sub(1) else {
            self.skip_asset();
            return None;
        };
        *self.imports_left = remaining;
        self.assets.read_asset(key)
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
        "audio" | "video" => {
            render_media(node, element, context);
            return;
        }
        "a" | "area" => {
            render_link(node, element, context);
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

fn render_link(
    node: NodeRef<'_, Node>,
    element: &scraper::node::Element,
    context: &mut RenderContext<'_, '_>,
) {
    let action = element
        .attr("href")
        .map(str::trim)
        .filter(|href| !href.is_empty())
        .and_then(|href| classify_link(href, context));
    let area = element.name() == "area";
    // Keep native keyboard activation for sound controls and image map areas.
    let tag = if area {
        "area"
    } else if matches!(action, Some(LinkAction::Sound(_))) {
        "button"
    } else {
        "a"
    };
    context.out.push('<');
    context.out.push_str(tag);
    if tag == "button" {
        write_attribute(&mut context.out, "type", "button");
    }
    write_global_attributes(element, context);
    match action {
        Some(LinkAction::Sound(key)) => {
            if area {
                write_attribute(&mut context.out, "href", "nsh-sound:");
            }
            write_attribute(&mut context.out, "data-nsh-action", "sound");
            write_attribute(&mut context.out, "data-nsh-key", &key);
        }
        Some(LinkAction::Anchor(anchor)) => {
            write_attribute(&mut context.out, "href", &anchor);
            write_attribute(&mut context.out, "data-nsh-action", "anchor");
            write_attribute(
                &mut context.out,
                "data-nsh-anchor",
                anchor.trim_start_matches('#'),
            );
        }
        Some(LinkAction::Entry { key, anchor }) => {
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
        }
        None => {}
    }
    context.out.push('>');
    if !area {
        render_children(node, context);
        context.out.push_str("</");
        context.out.push_str(tag);
        context.out.push('>');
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
    write_style_element(&String::from_utf8_lossy(&bytes), &href, context);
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
    write_style_element(&css, "", context);
}

fn write_style_element(css: &str, css_key: &str, context: &mut RenderContext<'_, '_>) {
    let css = sanitize_css(css, css_key, context);
    if css.trim().is_empty() {
        return;
    }
    let css = escape_style_end(&css);
    if !context.reserve(css.len().saturating_add("<style></style>".len())) {
        context.skip_asset();
        return;
    }
    context.out.push_str("<style>");
    context.out.push_str(&css);
    context.out.push_str("</style>");
}

fn escape_style_end(css: &str) -> Cow<'_, str> {
    let lower = css.to_ascii_lowercase();
    let mut ends = lower.match_indices("</style").peekable();
    if ends.peek().is_none() {
        return Cow::Borrowed(css);
    }
    let mut escaped = String::with_capacity(css.len());
    let mut start = 0;
    for (end, _) in ends {
        // HTML reads the style element as raw text. Escape only the closing-tag
        // prefix's slash, which still decodes to '/' in CSS strings.
        let slash = end + 1;
        escaped.push_str(&css[start..slash]);
        escaped.push_str(r"\2f ");
        start = slash + 1;
    }
    escaped.push_str(&css[start..]);
    Cow::Owned(escaped)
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
    let src = element
        .attr("src")
        .and_then(|raw| resolve_image_url(raw, context));
    let srcset = element
        .attr("srcset")
        .map(|raw| resolve_srcset(raw, src.as_deref().map_or(0, str::len), context))
        .unwrap_or_default();
    if src.is_none() && srcset.is_empty() {
        return;
    }
    context.out.push_str("<img");
    if let Some(src) = src {
        write_attribute(&mut context.out, "src", &src);
    }
    if !srcset.is_empty() {
        write_attribute(&mut context.out, "srcset", &srcset);
        if let Some(sizes) = element.attr("sizes") {
            write_attribute(&mut context.out, "sizes", sizes);
        }
    }
    write_global_attributes(element, context);
    context.out.push('>');
}

fn resolve_image_url(raw: &str, context: &mut RenderContext<'_, '_>) -> Option<String> {
    let src = decode_component(raw.trim());
    if src.is_empty() {
        return None;
    }
    let url = if is_bitmap_data_uri(&src) {
        context.reserve(src.len()).then_some(src)
    } else if has_scheme(&src) || src.starts_with("//") || src.starts_with("\\\\") {
        None
    } else if context.resource_links.is_some() {
        issue_resource_url(&src, context)
    } else {
        inline_image_url(&src, context)
    };
    if url.is_none() {
        context.skip_asset();
    }
    url
}

fn inline_image_url(src: &str, context: &RenderContext<'_, '_>) -> Option<String> {
    let bytes = context.assets.read_asset(src)?;
    let mime = image_mime(src, &bytes)?;
    let encoded_len = base64_len(bytes.len())
        .saturating_add(mime.len())
        .saturating_add(32);
    if !context.reserve(encoded_len) {
        return None;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

fn resolve_srcset(raw: &str, src_len: usize, context: &mut RenderContext<'_, '_>) -> String {
    let mut out = String::new();
    for candidate in parse_srcset::parse_srcset(raw) {
        let Some(mut url) = resolve_image_url(&candidate.url, context) else {
            continue;
        };
        if url.ends_with(',') || url.bytes().any(|byte| byte.is_ascii_whitespace()) {
            continue;
        }
        if let Some(w) = candidate.width {
            url.push_str(&format!(" {w}w"));
        }
        if let Some(h) = candidate.height {
            url.push_str(&format!(" {h}h"));
        }
        if let Some(x) = candidate.density.filter(|value| value.is_finite()) {
            url.push_str(&format!(" {x}x"));
        }
        if !context.reserve(
            src_len
                .saturating_add(out.len())
                .saturating_add(url.len() + 2),
        ) {
            context.skip_asset();
            break;
        }
        if !out.is_empty() {
            out.push_str(", ");
        }
        out.push_str(&url);
    }
    out
}

fn render_media(
    node: NodeRef<'_, Node>,
    element: &scraper::node::Element,
    context: &mut RenderContext<'_, '_>,
) {
    let src = element
        .attr("src")
        .and_then(|raw| resolve_media_url(raw, context));
    let sources: Vec<_> = if src.is_none() {
        node.children()
            .filter_map(|child| {
                let source = child
                    .value()
                    .as_element()
                    .filter(|node| node.name() == "source")?;
                let url = resolve_media_url(source.attr("src")?, context)?;
                Some((source, url))
            })
            .collect()
    } else {
        Vec::new()
    };
    if src.is_none() && sources.is_empty() {
        return;
    }
    let tag = element.name();
    context.out.push('<');
    context.out.push_str(tag);
    context.out.push_str(" controls preload=\"none\" controlslist=\"nodownload noremoteplayback\" disableremoteplayback disablepictureinpicture");
    if let Some(src) = src {
        write_attribute(&mut context.out, "src", &src);
    }
    write_global_attributes(element, context);
    context.out.push('>');
    for (source, url) in sources {
        context.out.push_str("<source");
        write_attribute(&mut context.out, "src", &url);
        for name in ["type", "media"] {
            if let Some(value) = source.attr(name) {
                write_attribute(&mut context.out, name, value);
            }
        }
        context.out.push('>');
    }
    context.out.push_str("</");
    context.out.push_str(tag);
    context.out.push('>');
}

fn resolve_media_url(raw: &str, context: &mut RenderContext<'_, '_>) -> Option<String> {
    if !context.include_assets {
        return None;
    }
    let src = decode_component(raw.trim());
    if src.is_empty()
        || has_scheme(&src)
        || src.starts_with("//")
        || src.starts_with("\\\\")
        || src.split(['/', '\\']).any(|part| part == "..")
    {
        return None;
    }
    issue_resource_url(&src, context)
}

fn issue_resource_url(src: &str, context: &mut RenderContext<'_, '_>) -> Option<String> {
    let links = context.resource_links.as_mut()?;
    context.assets.resolve(src).map(|key| links.issue(key))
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
            "usemap" => tag == "img" && value.starts_with('#') && value.len() > 1,
            "shape" | "coords" => tag == "area",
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

fn sniff_font(bytes: &[u8]) -> Option<&'static str> {
    match bytes.get(..4)? {
        b"wOFF" => Some("font/woff"),
        b"wOF2" => Some("font/woff2"),
        b"\0\x01\0\0" => Some("font/ttf"),
        b"OTTO" => Some("font/otf"),
        _ => None,
    }
}

pub(super) fn sniff_media(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        Some("audio/wav")
    } else if bytes.get(4..8) == Some(b"ftyp") {
        Some("video/mp4")
    } else {
        None
    }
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
/// Counts attempted import reads across all records and stylesheets of one entry.
const MAX_CSS_IMPORT_READS: usize = 32;
/// Bounds recursive rewriting independently of output size and import depth.
const MAX_CSS_BLOCK_DEPTH: u8 = 24;

fn sanitize_css(css: &str, css_key: &str, context: &mut RenderContext<'_, '_>) -> String {
    sanitize_css_at(css, css_key, context, 0)
}

/// Walks CSS tokens, including nested rules, leaving strings and comments as authored.
fn sanitize_css_at(
    css: &str,
    css_key: &str,
    context: &mut RenderContext<'_, '_>,
    import_depth: usize,
) -> String {
    let mut parser = Parser::new(css);
    parser.set_nested_block_limit(MAX_CSS_BLOCK_DEPTH);
    let key_count = context
        .resource_links
        .as_ref()
        .map_or(0, |links| links.keys.len());
    let mut out = String::with_capacity(css.len());
    if rewrite_css(&mut parser, css_key, context, import_depth, true, &mut out).is_err() {
        if let Some(links) = &mut context.resource_links {
            links.keys.truncate(key_count);
        }
        context.skip_asset();
        return String::new();
    }
    out
}

fn rewrite_css(
    parser: &mut Parser<'_>,
    css_key: &str,
    context: &mut RenderContext<'_, '_>,
    import_depth: usize,
    stylesheet_root: bool,
    out: &mut String,
) -> Result<(), ParseError<()>> {
    loop {
        let start = parser.position();
        let Ok(token) = parser.next_including_whitespace_and_comments().cloned() else {
            return Ok(());
        };
        match token {
            Token::AtKeyword(name) if name.eq_ignore_ascii_case("import") => {
                let import = parse_css_import(parser);
                // Imports are only valid at the root. Starting a new parser inside a block
                // would also compound the two depth budgets.
                if stylesheet_root
                    && import_depth < MAX_CSS_IMPORT_DEPTH
                    && let Ok(import) = import
                    && let Some(target) = local_css_key(css_key, &import.target)
                    && let Some(bytes) = context.read_css_import(&target)
                {
                    let nested = String::from_utf8_lossy(&bytes);
                    let rules = sanitize_css_at(&nested, &target, context, import_depth + 1);
                    out.push_str(&import.wrap(&rules));
                }
            }
            Token::UnquotedUrl(value) => out.push_str(&resolve_css_url(&value, css_key, context)),
            Token::Function(name) if name.eq_ignore_ascii_case("url") => {
                let value = parser
                    .parse_nested_block::<_, _, ()>(|block| Ok(block.expect_string_cloned()?));
                out.push_str(&match value {
                    Ok(value) => resolve_css_url(&value, css_key, context),
                    Err(_) => inert_url(),
                });
            }
            Token::BadUrl(_) => out.push_str(&inert_url()),
            Token::Function(name) if name.eq_ignore_ascii_case("expression") => {
                parser.parse_nested_block(|block| {
                    while block.next().is_ok() {}
                    Ok(())
                })?;
            }
            Token::Ident(name)
                if (name.eq_ignore_ascii_case("behavior")
                    || name.eq_ignore_ascii_case("-moz-binding"))
                    && parser.try_parse(Parser::expect_colon).is_ok() =>
            {
                parser.parse_until_before(Delimiter::Semicolon, |value| {
                    while value.next().is_ok() {}
                    Ok(())
                })?;
            }
            Token::Function(_)
            | Token::ParenthesisBlock
            | Token::CurlyBracketBlock
            | Token::SquareBracketBlock => {
                out.push_str(parser.slice_from(start));
                let end = parser.parse_nested_block(|block| {
                    rewrite_css(block, css_key, context, import_depth, false, out)?;
                    Ok(block.position())
                })?;
                out.push_str(parser.slice_from(end));
            }
            _ => out.push_str(parser.slice_from(start)),
        }
        if !context.reserve(out.len()) {
            return Err(ParseError::unexpected_token());
        }
    }
}

// WebView2 refuses custom-scheme font requests from the opaque frame.
// Keep fonts inline and bound their Base64 to the UTF-16 document budget.
const LINKED_FONT_MAX_BYTES: u64 = (MAX_FRAGMENT_BYTES / 2 / 4 * 3) as u64;

fn resolve_css_url(value: &str, css_key: &str, context: &mut RenderContext<'_, '_>) -> String {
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
    let linked_font = context.resource_links.is_some()
        && matches!(
            extension(&candidate).as_deref(),
            Some("woff" | "woff2" | "ttf" | "otf")
        );
    if context.resource_links.is_some() && !linked_font {
        if let Some(url) = issue_resource_url(&candidate, context) {
            return format!("url(\"{url}\")");
        }
        context.skip_asset();
        return inert_url();
    }
    let limit = if linked_font {
        LINKED_FONT_MAX_BYTES
    } else {
        MAX_ASSET_BYTES
    };
    let Ok(Some(bytes)) = context.assets.read(&candidate, limit) else {
        context.skip_asset();
        return inert_url();
    };
    let mime = if linked_font {
        sniff_font(&bytes)
    } else {
        asset_mime(&candidate, &bytes)
    };
    let Some(mime) = mime else {
        context.skip_asset();
        return inert_url();
    };
    if !context.reserve(
        base64_len(bytes.len())
            .saturating_add(mime.len())
            .saturating_add(32),
    ) {
        context.skip_asset();
        return inert_url();
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    format!("url(\"data:{mime};base64,{encoded}\")")
}

struct StylesheetImport<'a> {
    target: CowRcStr<'a>,
    layer: Option<&'a str>,
    supports: Option<&'a str>,
    media: &'a str,
}

impl StylesheetImport<'_> {
    fn wrap(&self, rules: &str) -> String {
        let mut out = String::new();
        let mut blocks = 0;
        if let Some(supports) = self.supports {
            out.push_str("@supports (");
            out.push_str(supports);
            out.push_str("){");
            blocks += 1;
        }
        if !self.media.is_empty() {
            out.push_str("@media ");
            out.push_str(self.media);
            out.push('{');
            blocks += 1;
        }
        if let Some(layer) = self.layer {
            out.push_str("@layer ");
            out.push_str(layer);
            out.push('{');
            blocks += 1;
        }
        out.push_str(rules);
        out.extend(std::iter::repeat_n('}', blocks));
        out
    }
}

/// Consumes one import even if it cannot be represented in the inline stylesheet.
fn parse_css_import<'i>(parser: &mut Parser<'i>) -> Result<StylesheetImport<'i>, ParseError<()>> {
    parser.parse_until_after(
        Delimiter::Semicolon | Delimiter::CurlyBracketBlock,
        |prelude| {
            let target = prelude.expect_url_or_string()?;
            let layer = if prelude
                .try_parse(|p| p.expect_ident_matching("layer"))
                .is_ok()
            {
                Some("")
            } else if prelude
                .try_parse(|p| p.expect_function_matching("layer"))
                .is_ok()
            {
                Some(prelude.parse_nested_block(|layer| {
                    let start = layer.position();
                    layer.expect_ident()?;
                    while layer.try_parse(|name| name.expect_delim('.')).is_ok() {
                        layer.expect_ident()?;
                    }
                    Ok(layer.slice_from(start).trim())
                })?)
            } else {
                None
            };
            let supports = if prelude
                .try_parse(|p| p.expect_function_matching("supports"))
                .is_ok()
            {
                Some(prelude.parse_nested_block(|condition| {
                    let start = condition.position();
                    read_import_condition(condition)?;
                    let condition = condition.slice_from(start).trim();
                    if condition.is_empty() {
                        return Err(ParseError::unexpected_token());
                    }
                    Ok(condition)
                })?)
            } else {
                None
            };
            let media_start = prelude.position();
            read_import_condition(prelude)?;
            Ok(StylesheetImport {
                target,
                layer,
                supports,
                media: prelude.slice_from(media_start).trim(),
            })
        },
    )
}

fn read_import_condition(parser: &mut Parser<'_>) -> Result<(), ParseError<()>> {
    while let Ok(token) = parser.next() {
        if token.is_parse_error() || matches!(token, Token::Semicolon | Token::CurlyBracketBlock) {
            return Err(ParseError::unexpected_token());
        }
    }
    Ok(())
}

fn inert_url() -> String {
    "url(\"data:,\")".to_owned()
}

fn escape_css_string(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn local_css_key(css_key: &str, value: &str) -> Option<String> {
    let value = decode_component(value);
    if value.is_empty() || has_scheme(&value) {
        return None;
    }
    let key = resolve_relative_key(css_key, &value)?;
    (!key.is_empty()).then_some(key)
}

fn resolve_relative_key(css_key: &str, value: &str) -> Option<String> {
    let value = value.split(['?', '#']).next().unwrap_or(value);
    let path = value.replace('\\', "/");
    if path.starts_with("//") {
        return None;
    }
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

fn normalize_segments(path: &str) -> Option<String> {
    let mut segments = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop()?;
            }
            other => segments.push(other),
        }
    }
    Some(segments.join("/"))
}
