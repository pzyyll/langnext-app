use langnext_native::ai_document::{
    AiDocumentFormat, AiDocumentNative, AiExtractRequest, AiExtractStatus, AiLineRange,
    AiSourceOpenStatus,
};

#[test]
fn txt_extract_returns_a_bounded_line_slice_with_a_stable_node_id() {
    let opened = AiDocumentNative::open_source("sun.txt".to_owned(), b"Sun\nMoon\n".to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    assert_eq!(opened.format, Some(AiDocumentFormat::Txt));
    let handle = opened.doc_handle.expect("docHandle");

    let request = AiExtractRequest {
        line_range: Some(AiLineRange { start: 1, end: 1 }),
    };
    let first = AiDocumentNative::extract(handle, request.clone());
    assert_eq!(first.status, AiExtractStatus::Ok);
    assert_eq!(first.slices.len(), 1);
    let slice = &first.slices[0];
    assert_eq!(slice.text, "Sun");
    assert_eq!(slice.line_start, 1);
    assert_eq!(slice.line_end, 1);
    assert!(slice.has_more);
    assert_eq!(slice.next_line, Some(2));
    assert!(!slice.node_id.is_empty());

    let again = AiDocumentNative::extract(handle, request);
    assert_eq!(again.status, AiExtractStatus::Ok);
    assert_eq!(again.slices[0].node_id, slice.node_id);
    AiDocumentNative::release_source(handle);
}

#[test]
fn released_source_handle_is_rejected_without_text() {
    let opened = AiDocumentNative::open_source("sun.txt".to_owned(), b"Sun\nMoon\n".to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    let handle = opened.doc_handle.expect("docHandle");
    AiDocumentNative::release_source(handle);

    let result = AiDocumentNative::extract(
        handle,
        AiExtractRequest {
            line_range: Some(AiLineRange { start: 1, end: 1 }),
        },
    );
    assert_eq!(result.status, AiExtractStatus::Stale);
    assert!(result.slices.is_empty());

    AiDocumentNative::release_source(handle);
}
