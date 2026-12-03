//! A per-view asset scheme. The renderer issues numbered URLs, not filesystem paths.

use std::sync::mpsc::sync_channel;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use nsh_core::{
    prelude::*,
    web_resource::{WebResource, WebResourceRequest},
};

use super::{
    image_formats::extra_image_png,
    read_resource_sync,
    render::{sniff_image, sniff_media},
};

pub(super) const RESOURCE_SCHEME: &str = "langnext-mdx-resource";
/// Caps pending reads for one visible document. A single worker serves its archive.
const MAX_QUEUED_READS: usize = 64;

fn scope_prefix(document_id: &str) -> Option<String> {
    if document_id.len() != 36
        || !document_id
            .bytes()
            .enumerate()
            .all(|(index, byte)| match index {
                8 | 13 | 18 | 23 => byte == b'-',
                _ => byte.is_ascii_hexdigit(),
            })
    {
        return None;
    }
    Some(format!("{RESOURCE_SCHEME}://entry/{document_id}/"))
}

pub(super) struct ResourceLinks {
    prefix: String,
    pub(super) keys: Vec<String>,
}

impl ResourceLinks {
    pub(super) fn new(document_id: &str) -> Option<Self> {
        Some(Self {
            prefix: scope_prefix(document_id)?,
            keys: Vec::new(),
        })
    }

    pub(super) fn issue(&mut self, key: String) -> String {
        let url = format!("{}{}", self.prefix, self.keys.len());
        self.keys.push(key);
        url
    }
}

fn resource_index(prefix: &str, url: &str) -> Option<usize> {
    let suffix = url.strip_prefix(prefix)?;
    if suffix.is_empty()
        || !suffix.bytes().all(|byte| byte.is_ascii_digit())
        || (suffix.len() > 1 && suffix.starts_with('0'))
    {
        return None;
    }
    suffix.parse().ok()
}

fn resource_handler(
    document_id: &str,
    dictionary: String,
    keys: Vec<String>,
    active: Arc<AtomicBool>,
) -> impl Fn(WebResourceRequest) + Send + Sync + 'static {
    let prefix = scope_prefix(document_id);
    let key_count = keys.len();
    let (queue, work) = sync_channel::<(usize, WebResourceRequest)>(MAX_QUEUED_READS);
    if prefix.is_some() && key_count != 0 {
        let live = active.clone();
        let worker = std::thread::Builder::new()
            .name("dict-resources".into())
            .spawn(move || {
                while let Ok((index, request)) = work.recv() {
                    if !live.load(Ordering::Acquire) || request.is_cancelled() {
                        continue;
                    }
                    let bytes = match read_resource_sync(&dictionary, &keys[index]) {
                        Ok(bytes) => bytes,
                        Err(error) => {
                            log::debug!("dictionary asset read failed: {error}");
                            continue;
                        }
                    };
                    let resource =
                        if let Some(mime) = sniff_image(&bytes).or_else(|| sniff_media(&bytes)) {
                            Some(WebResource::new(mime, bytes))
                        } else {
                            extra_image_png(&keys[index], &bytes)
                                .map(|png| WebResource::new("image/png", png))
                        };
                    if live.load(Ordering::Acquire)
                        && let Some(resource) = resource
                    {
                        request.respond(resource);
                    }
                }
            });
        if let Err(error) = worker {
            log::warn!("could not start dictionary resource worker: {error}");
        }
    }
    // Invalid requests and full queues drop the unanswered request, which WebView treats as a miss.
    move |request| {
        if active.load(Ordering::Acquire)
            && request.method() == "GET"
            && let Some(prefix) = &prefix
            && let Some(index) = resource_index(prefix, request.url())
            && index < key_count
        {
            let _ = queue.try_send((index, request));
        }
    }
}

#[derive(Debug, Clone, PartialEq, Props)]
pub struct DictionaryResourceViewProps {
    /// Trusted outer document containing the sandboxed entry frame.
    pub document: Prop<SharedString>,
    /// Unique document token, also in every asset URL issued by the renderer.
    pub document_id: Prop<SharedString>,
    /// Opaque reference to the dictionary that owns those assets.
    pub dictionary: Prop<SharedString>,
    /// Renderer-issued keys, addressed only by their index in this list.
    pub resource_keys: Prop<Vec<String>>,
    /// Script issued by the TSX host to address the trusted shell, not the frame.
    pub command: Prop<SharedString>,
    /// Whether the WebView owns scrolling instead of the drawer.
    pub scrollable: Prop<bool>,
}

#[derive(Event)]
pub enum DictionaryResourceViewEvent {
    /// A bridge message sent by the trusted shell.
    #[args(data)]
    Message(String),
    /// The outer document loaded.
    Load,
    /// The outer document could not load.
    Error,
}

/// The offline Windows dictionary WebView, with a revocable resource lease per mount.
#[component]
pub fn DictionaryResourceView(
    props: DictionaryResourceViewProps,
    cx: Scope<DictionaryResourceViewEvent>,
) -> impl IntoElement {
    let active = Arc::new(AtomicBool::new(true));
    let on_dispose = active.clone();
    cleanup(move || on_dispose.store(false, Ordering::Release));
    let handler = resource_handler(
        &props.document_id.get(),
        props.dictionary.get().to_string(),
        props.resource_keys.get(),
        active,
    );
    let web = element_ref();
    effect(move || {
        let script = props.command.get();
        if !script.is_empty() {
            web.inject_java_script(script.to_string());
        }
    });
    // NSH applies creation-only scheme props to a child, not to the exported root.
    view().child(
        web_view_html(props.document.get().to_string(), None)
            .flex_1()
            .element_ref(&web)
            .scrollable(props.scrollable)
            .url_scheme(RESOURCE_SCHEME, handler)
            .on_message(move |data: &str| {
                cx.emit(DictionaryResourceViewEvent::Message(data.to_owned()))
            })
            .on_load(move |_: &WebNavigation| cx.emit(DictionaryResourceViewEvent::Load))
            .on_error(move |_: &str| cx.emit(DictionaryResourceViewEvent::Error)),
    )
}

#[cfg(test)]
mod tests {
    use std::{path::Path, sync::mpsc::channel, time::Duration};

    use super::*;
    use crate::dictionary::issue_reference;

    #[test]
    fn a_handler_that_has_served_an_image_refuses_the_same_url_after_revocation() {
        let dictionary_path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mdict/resources-v2.mdx");
        let dictionary = issue_reference(&dictionary_path).expect("fixture reference");
        let document_id = "00000000-0000-4000-8000-000000000001";
        let mut links = ResourceLinks::new(document_id).expect("scope");
        let url = links.issue("img/one.png".into());
        let active = Arc::new(AtomicBool::new(true));
        let handle = resource_handler(document_id, dictionary, links.keys, active.clone());
        let get = || {
            let (send, receive) = channel();
            let (request, _) = WebResourceRequest::new(&url, "GET", move |answer| {
                send.send(answer).expect("request reply");
            });
            handle(request);
            receive.recv_timeout(Duration::from_secs(3)).expect("reply")
        };
        assert_eq!(&*get().expect("live image").mime_type, "image/png");
        active.store(false, Ordering::Release);
        assert!(get().is_none(), "the retired handler served an image");
    }
}
