// SPDX-License-Identifier: MIT
//! Metadata removal for the person's own images, before they are hashed and kept: the
//! camera's EXIF (location included) and XMP. The pixels are never decoded or
//! re-encoded; the file is copied segment by segment, chunk by chunk, with the metadata
//! left out. A file this can't walk cleanly is returned unchanged.
//!
//! A JPEG's EXIF orientation is the one thing kept (as a minimal EXIF holding nothing
//! else), so a phone photo doesn't turn sideways.

const EXIF_HEADER: &[u8] = b"Exif\0\0";
const XMP_HEADER: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";

/// `bytes` without their EXIF and XMP metadata; unchanged for a GIF, an unknown format
/// or a file that doesn't parse.
pub(crate) fn strip_metadata(bytes: Vec<u8>) -> Vec<u8> {
    let stripped = if bytes.starts_with(b"\xff\xd8\xff") {
        strip_jpeg(&bytes)
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        strip_png(&bytes)
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        strip_webp(&bytes)
    } else {
        None
    };
    stripped.unwrap_or(bytes)
}

/// The EXIF orientation (2 to 8) in a JPEG's EXIF payload (after `Exif\0\0`), if it has
/// one that turns the picture.
fn exif_orientation(tiff: &[u8]) -> Option<u16> {
    let big = match tiff.get(..2)? {
        b"MM" => true,
        b"II" => false,
        _ => return None,
    };
    let u16_at = |at: usize| -> Option<u16> {
        let b: [u8; 2] = Result::ok(tiff.get(at..at + 2)?.try_into())?;
        Some(if big {
            u16::from_be_bytes(b)
        } else {
            u16::from_le_bytes(b)
        })
    };
    let u32_at = |at: usize| -> Option<u32> {
        let b: [u8; 4] = Result::ok(tiff.get(at..at + 4)?.try_into())?;
        Some(if big {
            u32::from_be_bytes(b)
        } else {
            u32::from_le_bytes(b)
        })
    };
    if u16_at(2)? != 42 {
        return None;
    }
    let ifd = u32_at(4)? as usize;
    let count = u16_at(ifd)? as usize;
    for i in 0..count {
        let entry = ifd + 2 + i * 12;
        if u16_at(entry)? == 0x0112 && u16_at(entry + 2)? == 3 {
            let value = u16_at(entry + 8)?;
            return (2..=8).contains(&value).then_some(value);
        }
    }
    None
}

/// An APP1 segment holding only the orientation, big-endian.
fn orientation_segment(orientation: u16) -> Vec<u8> {
    let mut s = vec![0xff, 0xe1, 0x00, 34];
    s.extend_from_slice(EXIF_HEADER);
    s.extend_from_slice(b"MM\0\x2a\0\0\0\x08");
    s.extend_from_slice(&[0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1]);
    s.extend_from_slice(&orientation.to_be_bytes());
    s.extend_from_slice(&[0, 0]);
    s.extend_from_slice(&[0, 0, 0, 0]);
    s
}

fn strip_jpeg(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[..2]);
    let mut orientation = None;
    let mut at = 2;
    loop {
        if *data.get(at)? != 0xff {
            return None;
        }
        let marker = *data.get(at + 1)?;
        if marker == 0xff {
            // Fill byte before a marker.
            out.push(0xff);
            at += 1;
            continue;
        }
        // The scan (or the end): the rest is entropy-coded data, copied as is.
        if marker == 0xda || marker == 0xd9 {
            out.extend_from_slice(&data[at..]);
            break;
        }
        let len = u16::from_be_bytes([*data.get(at + 2)?, *data.get(at + 3)?]) as usize;
        let end = at + 2 + len;
        if len < 2 || end > data.len() {
            return None;
        }
        let payload = &data[at + 4..end];
        let metadata =
            marker == 0xe1 && (payload.starts_with(EXIF_HEADER) || payload.starts_with(XMP_HEADER));
        if metadata {
            if payload.starts_with(EXIF_HEADER) && orientation.is_none() {
                orientation = exif_orientation(&payload[EXIF_HEADER.len()..]);
            }
        } else {
            out.extend_from_slice(&data[at..end]);
        }
        at = end;
    }
    if let Some(o) = orientation {
        // Right after the SOI, where the EXIF was.
        let segment = orientation_segment(o);
        out.splice(2..2, segment);
    }
    (out.len() != data.len()).then_some(out)
}

fn strip_png(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[..8]);
    let mut at = 8;
    let mut dropped = false;
    while at < data.len() {
        let len = u32::from_be_bytes(Result::ok(data.get(at..at + 4)?.try_into())?) as usize;
        let kind = data.get(at + 4..at + 8)?;
        let end = at.checked_add(12)?.checked_add(len)?;
        let body = data.get(at + 8..at + 8 + len)?;
        data.get(at + 8 + len..end)?;
        let xmp_text =
            (kind == b"iTXt" || kind == b"tEXt") && body.starts_with(b"XML:com.adobe.xmp\0");
        if kind == b"eXIf" || xmp_text {
            dropped = true;
        } else {
            out.extend_from_slice(&data[at..end]);
        }
        at = end;
    }
    dropped.then_some(out)
}

fn strip_webp(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[..12]);
    let mut at = 12;
    let mut dropped = false;
    while at < data.len() {
        let kind = data.get(at..at + 4)?;
        let len = u32::from_le_bytes(Result::ok(data.get(at + 4..at + 8)?.try_into())?) as usize;
        let end = (at.checked_add(8)?.checked_add(len)?.checked_add(len & 1)?).min(data.len());
        data.get(at + 8..at + 8 + len)?;
        if kind == b"EXIF" || kind == b"XMP " {
            dropped = true;
        } else if kind == b"VP8X" && len >= 1 {
            let start = out.len();
            out.extend_from_slice(&data[at..end]);
            // The flags byte: the EXIF (0x08) and XMP (0x04) bits go with their chunks.
            out[start + 8] &= !0x0c;
        } else {
            out.extend_from_slice(&data[at..end]);
        }
        at = end;
    }
    if !dropped {
        return None;
    }
    let riff_len = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&riff_len.to_le_bytes());
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg_segment(marker: u8, payload: &[u8]) -> Vec<u8> {
        let mut s = vec![0xff, marker];
        s.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
        s.extend_from_slice(payload);
        s
    }

    /// A tiny JPEG: SOI, APP0, `extra` segments, SOF0 (2 x 3), SOS and scan data, EOI.
    fn jpeg(extra: &[Vec<u8>]) -> Vec<u8> {
        let mut d = vec![0xff, 0xd8];
        d.extend(jpeg_segment(0xe0, b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0"));
        for e in extra {
            d.extend_from_slice(e);
        }
        d.extend(jpeg_segment(0xc0, &[8, 0, 3, 0, 2, 1, 1, 0x11, 0]));
        d.extend(jpeg_segment(0xda, &[1, 1, 0, 0, 0x3f, 0]));
        d.extend_from_slice(&[0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]);
        d
    }

    fn exif_with(orientation: Option<u16>) -> Vec<u8> {
        // Little-endian TIFF with a GPS-ish pointer entry and, if asked, an orientation.
        let mut t = b"II*\0\x08\0\0\0".to_vec();
        let entries: u16 = if orientation.is_some() { 2 } else { 1 };
        t.extend_from_slice(&entries.to_le_bytes());
        if let Some(o) = orientation {
            t.extend_from_slice(&[0x12, 0x01, 3, 0, 1, 0, 0, 0]);
            t.extend_from_slice(&o.to_le_bytes());
            t.extend_from_slice(&[0, 0]);
        }
        t.extend_from_slice(&[0x25, 0x88, 4, 0, 1, 0, 0, 0, 0x40, 0, 0, 0]);
        t.extend_from_slice(&[0, 0, 0, 0]);
        let mut payload = EXIF_HEADER.to_vec();
        payload.extend(t);
        jpeg_segment(0xe1, &payload)
    }

    #[test]
    fn jpeg_loses_exif_and_xmp_and_keeps_the_rest_byte_for_byte() {
        let mut xmp = XMP_HEADER.to_vec();
        xmp.extend_from_slice(b"<x:xmpmeta/>");
        let plain = jpeg(&[]);
        let tagged = jpeg(&[exif_with(None), jpeg_segment(0xe1, &xmp)]);
        assert_ne!(plain, tagged);
        assert_eq!(strip_metadata(tagged), plain);
    }

    #[test]
    fn jpeg_keeps_only_a_turning_orientation() {
        let plain = jpeg(&[]);
        let out = strip_metadata(jpeg(&[exif_with(Some(6))]));
        assert_eq!(&out[..2], b"\xff\xd8");
        assert_eq!(&out[2..2 + 36], &orientation_segment(6)[..]);
        assert_eq!(
            &out[2 + 36..],
            &plain[2..],
            "everything after is the original"
        );
        assert_eq!(exif_orientation(&out[2 + 6 + 4..2 + 36]), Some(6));
        // Orientation 1 (upright) needs no tag.
        assert_eq!(strip_metadata(jpeg(&[exif_with(Some(1))])), plain);
    }

    #[test]
    fn jpeg_without_metadata_is_unchanged() {
        let plain = jpeg(&[]);
        assert_eq!(strip_metadata(plain.clone()), plain);
    }

    fn png_chunk(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut c = (body.len() as u32).to_be_bytes().to_vec();
        c.extend_from_slice(kind);
        c.extend_from_slice(body);
        c.extend_from_slice(&[0xde, 0xad, 0xbe, 0xef]);
        c
    }

    fn png(extra: &[Vec<u8>]) -> Vec<u8> {
        let mut d = b"\x89PNG\r\n\x1a\n".to_vec();
        d.extend(png_chunk(b"IHDR", &[0, 0, 0, 2, 0, 0, 0, 3, 8, 2, 0, 0, 0]));
        for e in extra {
            d.extend_from_slice(e);
        }
        d.extend(png_chunk(b"IDAT", &[1, 2, 3]));
        d.extend(png_chunk(b"IEND", &[]));
        d
    }

    #[test]
    fn png_loses_exif_and_xmp_chunks_only() {
        let plain = png(&[png_chunk(b"tEXt", b"Comment\0kept")]);
        let tagged = png(&[
            png_chunk(b"eXIf", b"MM\0*gps"),
            png_chunk(b"tEXt", b"Comment\0kept"),
            png_chunk(b"iTXt", b"XML:com.adobe.xmp\0\0\0\0\0<x/>"),
        ]);
        assert_eq!(strip_metadata(tagged), plain);
    }

    fn webp_chunk(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut c = kind.to_vec();
        c.extend_from_slice(&(body.len() as u32).to_le_bytes());
        c.extend_from_slice(body);
        if body.len() % 2 == 1 {
            c.push(0);
        }
        c
    }

    fn webp(flags: u8, extra: &[Vec<u8>]) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        body.extend(webp_chunk(b"VP8X", &[flags, 0, 0, 0, 1, 0, 0, 2, 0, 0]));
        for e in extra {
            body.extend_from_slice(e);
        }
        body.extend(webp_chunk(b"VP8 ", &[9, 8, 7]));
        let mut d = b"RIFF".to_vec();
        d.extend_from_slice(&(body.len() as u32).to_le_bytes());
        d.extend(body);
        d
    }

    #[test]
    fn webp_loses_exif_and_xmp_chunks_clears_their_flags_and_fixes_the_size() {
        let plain = webp(0x10, &[]);
        let tagged = webp(
            0x10 | 0x08 | 0x04,
            &[
                webp_chunk(b"EXIF", b"II*\0gps"),
                webp_chunk(b"XMP ", b"<x/>"),
            ],
        );
        assert_eq!(strip_metadata(tagged), plain);
    }

    #[test]
    fn a_malformed_file_and_a_gif_come_back_unchanged() {
        let mut bad = jpeg(&[exif_with(None)]);
        bad.truncate(bad.len() - 30);
        assert_eq!(strip_metadata(bad.clone()), bad);
        let gif = b"GIF89a\x01\0\x01\0\0\0\0;".to_vec();
        assert_eq!(strip_metadata(gif.clone()), gif);
        assert_eq!(strip_metadata(Vec::new()), Vec::<u8>::new());
    }
}
