//! Bounded text sample extraction for language detection across supported document formats.

use std::io::{Cursor, Read};

use flate2::read::ZlibDecoder;
use zip::ZipArchive;

const MAX_SAMPLE_CHARS: usize = 2_000;
const MAX_EXTRACT_BYTES: u64 = 1_048_576;
const MAX_TXT_SCAN_BYTES: usize = 16_384;
const MAX_PDF_STREAMS: usize = 32;

/// Extracts a bounded, normalized prose sample from a PDF, DOCX, PPTX, or TXT payload.
pub fn extract_document_sample(name: &str, bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let lower = name.to_ascii_lowercase();
    let sample = if lower.ends_with(".txt") {
        extract_txt(bytes)
    } else if lower.ends_with(".docx") {
        extract_docx(bytes)
    } else if lower.ends_with(".pptx") {
        extract_pptx(bytes)
    } else if lower.ends_with(".pdf") {
        extract_pdf(bytes)
    } else {
        None
    }?;
    if !sample.chars().any(|ch| ch.is_alphabetic()) {
        return None;
    }
    Some(sample)
}

fn finish_sample(out: &str) -> Option<String> {
    let trimmed = out.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn push_collapsed(out: &mut String, out_chars: &mut usize, fragment: &str) -> bool {
    for word in fragment.split_whitespace() {
        if *out_chars >= MAX_SAMPLE_CHARS {
            return true;
        }
        if !out.is_empty() && !out.ends_with(' ') {
            out.push(' ');
            *out_chars += 1;
        }
        for ch in word.chars() {
            if *out_chars >= MAX_SAMPLE_CHARS {
                return true;
            }
            out.push(ch);
            *out_chars += 1;
        }
    }
    *out_chars >= MAX_SAMPLE_CHARS
}

fn trim_utf8_prefix(bytes: &[u8]) -> String {
    let mut end = bytes.len().min(MAX_TXT_SCAN_BYTES);
    // Step back from any split trailing multi-byte UTF-8 sequence so cutoff stays valid.
    while end > 0 && end < bytes.len() && (bytes[end] & 0b1100_0000) == 0b1000_0000 {
        end -= 1;
    }
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

fn decode_utf16_pairs(bytes: &[u8], little_endian: bool) -> String {
    let limit = bytes.len().min(MAX_TXT_SCAN_BYTES) & !1;
    let units = bytes[..limit].as_chunks::<2>().0.iter().map(|&pair| {
        if little_endian {
            u16::from_le_bytes(pair)
        } else {
            u16::from_be_bytes(pair)
        }
    });
    char::decode_utf16(units)
        .filter_map(|item| item.ok())
        .take(MAX_SAMPLE_CHARS)
        .collect()
}

fn extract_txt(bytes: &[u8]) -> Option<String> {
    let raw = if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        trim_utf8_prefix(rest)
    } else if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        decode_utf16_pairs(rest, true)
    } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        decode_utf16_pairs(rest, false)
    } else {
        trim_utf8_prefix(bytes)
    };
    let mut out = String::new();
    let mut chars = 0;
    push_collapsed(&mut out, &mut chars, &raw);
    finish_sample(&out)
}

fn collect_xml_text(xml: &str, out: &mut String, out_chars: &mut usize) -> bool {
    let Ok(doc) = roxmltree::Document::parse(xml) else {
        return false;
    };
    for node in doc.descendants() {
        if node.is_text() {
            if let Some(text) = node.text()
                && push_collapsed(out, out_chars, text)
            {
                return true;
            }
        } else if node.is_element() {
            let name = node.tag_name().name();
            if matches!(name, "p" | "br" | "cr" | "tab")
                && !out.is_empty()
                && !out.ends_with(' ')
                && *out_chars < MAX_SAMPLE_CHARS
            {
                out.push(' ');
                *out_chars += 1;
            }
        }
    }
    *out_chars >= MAX_SAMPLE_CHARS
}

fn read_zip_xml(archive: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Option<String> {
    let file = archive.by_name(name).ok()?;
    let mut limited = file.take(MAX_EXTRACT_BYTES);
    let mut buf = Vec::new();
    limited.read_to_end(&mut buf).ok()?;
    String::from_utf8(buf).ok()
}

fn extract_docx(bytes: &[u8]) -> Option<String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).ok()?;
    let xml = read_zip_xml(&mut archive, "word/document.xml")?;
    let mut out = String::new();
    let mut chars = 0;
    collect_xml_text(&xml, &mut out, &mut chars);
    finish_sample(&out)
}

fn parse_slide_index(name: &str) -> Option<u32> {
    let number = name
        .strip_prefix("ppt/slides/slide")?
        .strip_suffix(".xml")?;
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    number.parse().ok()
}

fn extract_pptx(bytes: &[u8]) -> Option<String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).ok()?;
    let mut slides: Vec<(u32, String)> = Vec::new();
    for index in 0..archive.len() {
        if let Ok(entry) = archive.by_index(index)
            && let Ok(name) = entry.name()
        {
            let name = name.into_owned();
            if let Some(slide_no) = parse_slide_index(&name) {
                slides.push((slide_no, name));
            }
        }
    }
    slides.sort_by_key(|(slide_no, _)| *slide_no);
    let mut out = String::new();
    let mut chars = 0;
    for (_, name) in slides {
        if let Some(xml) = read_zip_xml(&mut archive, &name)
            && collect_xml_text(&xml, &mut out, &mut chars)
        {
            break;
        }
    }
    finish_sample(&out)
}

fn find_bytes(haystack: &[u8], needle: &[u8], start: usize) -> Option<usize> {
    haystack
        .get(start..)?
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|offset| start + offset)
}

fn is_pdf_token_boundary(byte: Option<u8>) -> bool {
    match byte {
        None => true,
        Some(b) => {
            b.is_ascii_whitespace() || matches!(b, b'<' | b'>' | b'/' | b'[' | b']' | b'(' | b')')
        }
    }
}

fn decode_pdf_literal(raw: &[u8]) -> String {
    let mut bytes = Vec::with_capacity(raw.len());
    let mut idx = 0;
    while idx < raw.len() {
        if raw[idx] == b'\\' && idx + 1 < raw.len() {
            idx += 1;
            match raw[idx] {
                b'n' => bytes.push(b'\n'),
                b'r' => bytes.push(b'\r'),
                b't' => bytes.push(b'\t'),
                b'b' => bytes.push(0x08),
                b'f' => bytes.push(0x0C),
                b'(' | b')' | b'\\' => bytes.push(raw[idx]),
                b'\r' => {
                    if raw.get(idx + 1) == Some(&b'\n') {
                        idx += 1;
                    }
                }
                b'\n' => {}
                c if (b'0'..=b'7').contains(&c) => {
                    let mut val = c - b'0';
                    for _ in 0..2 {
                        if let Some(&next) = raw.get(idx + 1)
                            && (b'0'..=b'7').contains(&next)
                        {
                            idx += 1;
                            val = val.wrapping_mul(8).wrapping_add(next - b'0');
                        } else {
                            break;
                        }
                    }
                    bytes.push(val);
                }
                other => bytes.push(other),
            }
        } else {
            bytes.push(raw[idx]);
        }
        idx += 1;
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return decode_utf16_pairs(rest, false);
    }
    bytes
        .into_iter()
        .filter(|&b| b >= 0x20 || b == b'\n' || b == b'\t')
        .map(|b| b as char)
        .collect()
}

fn decode_pdf_hex_utf16(hex: &[u8]) -> Option<String> {
    let digits: Vec<u8> = hex
        .iter()
        .copied()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if digits.len() < 4 || !digits.len().is_multiple_of(2) {
        return None;
    }
    let mut decoded = Vec::with_capacity(digits.len() / 2);
    for pair in digits.as_chunks::<2>().0 {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        decoded.push(((hi << 4) | lo) as u8);
    }
    let rest = decoded.strip_prefix(&[0xFE, 0xFF])?;
    Some(decode_utf16_pairs(rest, false))
}

fn collect_pdf_text_blocks(stream_bytes: &[u8], out: &mut String, out_chars: &mut usize) -> bool {
    let mut cursor = 0;
    while let Some(bt_pos) = find_bytes(stream_bytes, b"BT", cursor) {
        let before = bt_pos
            .checked_sub(1)
            .and_then(|i| stream_bytes.get(i).copied());
        let after = stream_bytes.get(bt_pos + 2).copied();
        if !is_pdf_token_boundary(before) || !is_pdf_token_boundary(after) {
            cursor = bt_pos + 2;
            continue;
        }
        let Some(et_pos) = find_bytes(stream_bytes, b"ET", bt_pos + 2) else {
            break;
        };
        let block = &stream_bytes[bt_pos + 2..et_pos];
        let mut pos = 0;
        while pos < block.len() {
            match block[pos] {
                b'(' => {
                    let start = pos + 1;
                    let mut depth = 1_usize;
                    pos += 1;
                    while pos < block.len() && depth > 0 {
                        if block[pos] == b'\\' {
                            pos += 2;
                            continue;
                        }
                        if block[pos] == b'(' {
                            depth += 1;
                        } else if block[pos] == b')' {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        pos += 1;
                    }
                    let text = decode_pdf_literal(&block[start..pos.min(block.len())]);
                    if push_collapsed(out, out_chars, &text) {
                        return true;
                    }
                }
                b'<' if block.get(pos + 1) != Some(&b'<') => {
                    if let Some(close) = find_bytes(block, b">", pos + 1) {
                        if let Some(text) = decode_pdf_hex_utf16(&block[pos + 1..close])
                            && push_collapsed(out, out_chars, &text)
                        {
                            return true;
                        }
                        pos = close;
                    }
                }
                _ => {}
            }
            pos += 1;
        }
        cursor = et_pos + 2;
    }
    *out_chars >= MAX_SAMPLE_CHARS
}

fn extract_pdf(bytes: &[u8]) -> Option<String> {
    if !bytes.starts_with(b"%PDF") {
        return None;
    }
    let mut out = String::new();
    let mut chars = 0;

    if collect_pdf_text_blocks(bytes, &mut out, &mut chars) {
        return finish_sample(&out);
    }

    let mut pos = 0;
    let mut scanned = 0;
    while scanned < MAX_PDF_STREAMS {
        let Some(stream_idx) = find_bytes(bytes, b"stream", pos) else {
            break;
        };
        let body_start = if bytes.get(stream_idx + 6..stream_idx + 8) == Some(b"\r\n") {
            stream_idx + 8
        } else if bytes.get(stream_idx + 6) == Some(&b'\n')
            || bytes.get(stream_idx + 6) == Some(&b'\r')
        {
            stream_idx + 7
        } else {
            pos = stream_idx + 6;
            continue;
        };
        let Some(end_idx) = find_bytes(bytes, b"endstream", body_start) else {
            break;
        };
        scanned += 1;
        let payload = &bytes[body_start..end_idx];
        let mut decoded = Vec::new();
        if ZlibDecoder::new(payload)
            .take(MAX_EXTRACT_BYTES)
            .read_to_end(&mut decoded)
            .is_ok()
            && !decoded.is_empty()
            && collect_pdf_text_blocks(&decoded, &mut out, &mut chars)
        {
            break;
        }
        pos = end_idx + 9;
    }

    finish_sample(&out)
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Write};

    use flate2::Compression;
    use flate2::write::ZlibEncoder;
    use zip::ZipWriter;
    use zip::write::SimpleFileOptions;

    use super::extract_document_sample;

    fn make_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            for &(name, body) in entries {
                writer
                    .start_file(name, SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(body.as_bytes()).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    #[test]
    fn extracts_txt_utf8_and_utf16() {
        assert_eq!(
            extract_document_sample("notes.txt", "  Hello   world\nfrom   TXT  ".as_bytes()),
            Some("Hello world from TXT".to_owned())
        );

        let mut utf16 = vec![0xFF, 0xFE];
        for unit in "你好世界".encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(
            extract_document_sample("readme.txt", &utf16),
            Some("你好世界".to_owned())
        );

        assert_eq!(extract_document_sample("nums.txt", b"12345 6789"), None);
    }

    #[test]
    fn extracts_docx_and_pptx_in_order() {
        let docx = make_zip(&[(
            "word/document.xml",
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First paragraph</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body></w:document>"#,
        )]);
        assert_eq!(
            extract_document_sample("spec.docx", &docx),
            Some("First paragraph Second line".to_owned())
        );

        let pptx = make_zip(&[
            (
                "ppt/slides/slide10.xml",
                r#"<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>Slide ten</a:t></p:sld>"#,
            ),
            (
                "ppt/slides/slide2.xml",
                r#"<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>Slide two</a:t></p:sld>"#,
            ),
            (
                "ppt/slides/slide1.xml",
                r#"<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:t>Slide one</a:t></p:sld>"#,
            ),
        ]);
        assert_eq!(
            extract_document_sample("deck.pptx", &pptx),
            Some("Slide one Slide two Slide ten".to_owned())
        );
    }

    #[test]
    fn extracts_uncompressed_and_flate_pdf_and_ignores_image_only() {
        let plain_pdf = b"%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT /F1 12 Tf (Quarterly report summary) Tj ET\nendstream";
        assert_eq!(
            extract_document_sample("report.pdf", plain_pdf),
            Some("Quarterly report summary".to_owned())
        );

        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder
            .write_all(b"BT /F1 12 Tf [(Bonjour ) 20 (le monde) <FEFF4E2D6587>] TJ ET")
            .unwrap();
        let compressed = encoder.finish().unwrap();
        let mut flate_pdf = Vec::from(&b"%PDF-1.4\nstream\n"[..]);
        flate_pdf.extend_from_slice(&compressed);
        flate_pdf.extend_from_slice(b"\nendstream");
        assert_eq!(
            extract_document_sample("bonjour.pdf", &flate_pdf),
            Some("Bonjour le monde 中文".to_owned())
        );

        assert_eq!(
            extract_document_sample("scan.pdf", b"%PDF-1.4\n1 0 obj\n<< /Subtype /Image >>"),
            None
        );
    }
}
