// SPDX-License-Identifier: MIT
//! The person's own images for chat: dropped from Finder or pasted. The host reads a
//! dropped path only when the OS delivered it to that window's drag-drop moments ago
//! ([`DropRegistry`]), keeps the image in the media cache, and hands the webview a
//! single-use token ([`IngestTokens`]) that a send resolves to the cached attachment.
//! The webview never sends a path or a hash.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use super::{Attachment, MediaState, MAX_BYTES};

/// How long a dropped path stays readable after the OS delivered it.
pub const DROP_TTL: Duration = Duration::from_secs(60);
/// How long an ingest token stays sendable.
pub const TOKEN_TTL: Duration = Duration::from_secs(10 * 60);
/// The most images one message carries.
pub const MAX_IMAGES: usize = 8;
/// The alt a pasted image is staged with.
pub const PASTED_ALT: &str = "Pasted image";

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The paths each window's native drag-drop delivered, by window label, each readable
/// once within [`DROP_TTL`].
#[derive(Default)]
pub(crate) struct DropRegistry {
    drops: Mutex<HashMap<(String, PathBuf), Instant>>,
}

impl DropRegistry {
    /// The OS dropped `paths` on the window `label` at `now`.
    pub(crate) fn record(&self, label: &str, paths: &[PathBuf], now: Instant) {
        let mut drops = lock(&self.drops);
        std::collections::HashMap::retain(&mut drops, |_, at| now.duration_since(*at) < DROP_TTL);
        for path in paths {
            drops.insert((label.to_string(), path.clone()), now);
        }
    }

    /// Take `path` as dropped on `label`: refused unless the OS delivered it there within
    /// [`DROP_TTL`] of `now` and it was not taken before.
    pub(crate) fn take(&self, label: &str, path: &Path, now: Instant) -> Result<(), String> {
        let at = lock(&self.drops).remove(&(label.to_string(), path.to_path_buf()));
        match at {
            Some(at) if now.duration_since(at) < DROP_TTL => Ok(()),
            _ => Err("not a dropped file".into()),
        }
    }
}

/// Ingested images waiting for their send, by token, each sendable once within
/// [`TOKEN_TTL`].
#[derive(Default)]
pub(crate) struct IngestTokens {
    tokens: Mutex<HashMap<String, (Attachment, Instant)>>,
}

impl IngestTokens {
    /// Hold `attachment` under a new token.
    pub(crate) fn issue(&self, attachment: Attachment, now: Instant) -> String {
        let token = uuid::Uuid::new_v4().simple().to_string();
        let mut tokens = lock(&self.tokens);
        std::collections::HashMap::retain(&mut tokens, |_, (_, at)| {
            now.duration_since(*at) < TOKEN_TTL
        });
        tokens.insert(token.clone(), (attachment, now));
        token
    }

    /// The attachment `token` holds, once: refused when unknown, used or expired.
    pub(crate) fn take(&self, token: &str, now: Instant) -> Result<Attachment, String> {
        match lock(&self.tokens).remove(token) {
            Some((attachment, at)) if now.duration_since(at) < TOKEN_TTL => Ok(attachment),
            Some(_) => Err("the staged image expired; add it again".into()),
            None => Err("the staged image is no longer available; add it again".into()),
        }
    }

    /// The images `wanted` hold, in order, each once: all or none. When one is refused (unknown,
    /// used or expired), those already taken go back under their own tokens, so the send
    /// can be tried again as it was. Over [`MAX_IMAGES`] is refused before any is taken.
    pub(crate) fn take_all(
        &self,
        wanted: &[String],
        now: Instant,
    ) -> Result<Vec<(String, Attachment)>, String> {
        if wanted.len() > MAX_IMAGES {
            return Err(format!("send at most {MAX_IMAGES} images in one message"));
        }
        let mut taken: Vec<(String, Attachment)> = Vec::with_capacity(wanted.len());
        for token in wanted {
            match self.take(token, now) {
                Ok(attachment) => taken.push((token.clone(), attachment)),
                Err(refusal) => {
                    self.settle_all(taken, false, now);
                    return Err(refusal);
                }
            }
        }
        Ok(taken)
    }

    /// [`Self::settle`] for every image of a send, each under its own token.
    pub(crate) fn settle_all(&self, taken: Vec<(String, Attachment)>, sent: bool, now: Instant) {
        for (token, attachment) in taken {
            self.settle(&token, attachment, sent, now);
        }
    }

    /// After a send that took `attachment` from `token`: a send that did not go puts it back
    /// under the same token, sendable for [`TOKEN_TTL`] from `now`, so its retry sends the same
    /// image. A send that went leaves the token spent.
    pub(crate) fn settle(&self, token: &str, attachment: Attachment, sent: bool, now: Instant) {
        if !sent {
            lock(&self.tokens).insert(token.to_string(), (attachment, now));
        }
    }
}

/// An image staged for a send: its token and what the composer shows.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestedImage {
    pub token: String,
    pub alt: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    /// A `data:` URL of the image, for the chip's thumbnail.
    pub preview: String,
}

/// Why an ingest was refused, as the composer says it.
fn refusal(reason: &str) -> String {
    match reason {
        "size" => "That image is over 8 MB.".into(),
        "type" => "Only PNG, JPEG, GIF and WebP images can be sent.".into(),
        "pixels" => "That image is too large (over 4096 pixels a side).".into(),
        other => other.to_string(),
    }
}

/// Read the dropped file at `path`: only a regular file, never following a link or
/// waiting on a pipe, and no more than one byte past [`MAX_BYTES`].
fn read_dropped(path: &Path) -> Result<Vec<u8>, String> {
    let file = crate::agents::content_reader::open_no_follow(path)
        .map_err(|_| "That file can't be read.".to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Only image files can be sent.".into());
    }
    if meta.len() > MAX_BYTES as u64 {
        return Err(refusal("size"));
    }
    super::read_limited(file)
}

/// Keep `bytes` in the media cache as an image with `alt`, and issue its token.
fn keep(
    media: &MediaState,
    tokens: &IngestTokens,
    bytes: Vec<u8>,
    alt: &str,
    now: Instant,
) -> Result<IngestedImage, String> {
    use base64::Engine;
    if bytes.len() > MAX_BYTES {
        return Err(refusal("size"));
    }
    // Before the hash: the same photo with and without its location dedupes, and the
    // chip, the cache and the agent all see the stripped file.
    let bytes = super::strip::strip_metadata(bytes);
    let preview = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let a = super::cache_local_media(bytes, alt, media)?;
    if a.state != "cached" {
        return Err(refusal(a.reason.as_deref().unwrap_or("type")));
    }
    let mime = a.mime.clone().unwrap_or_default();
    let (alt, width, height, bytes) = (
        a.alt.clone(),
        a.width.unwrap_or(0),
        a.height.unwrap_or(0),
        a.bytes.unwrap_or(0),
    );
    Ok(IngestedImage {
        token: tokens.issue(a, now),
        alt,
        preview: format!("data:{mime};base64,{preview}"),
        mime,
        width,
        height,
        bytes,
    })
}

/// Ingest the image the OS dropped at `path` on window `label`: refused unless the
/// registry holds that drop. Its alt is the file name. Blocking.
pub(crate) fn ingest_drop(
    media: &MediaState,
    drops: &DropRegistry,
    tokens: &IngestTokens,
    label: &str,
    path: &Path,
    now: Instant,
) -> Result<IngestedImage, String> {
    drops.take(label, path, now)?;
    let bytes = read_dropped(path)?;
    let alt = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !str::is_empty(n.trim()))
        .unwrap_or_else(|| "Dropped image".into());
    keep(media, tokens, bytes, &alt, now)
}

/// Ingest a pasted image's `bytes`. Blocking.
pub(crate) fn ingest_paste(
    media: &MediaState,
    tokens: &IngestTokens,
    bytes: Vec<u8>,
    now: Instant,
) -> Result<IngestedImage, String> {
    keep(media, tokens, bytes, PASTED_ALT, now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn png() -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        b.extend_from_slice(&2u32.to_be_bytes());
        b.extend_from_slice(&3u32.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0]);
        b
    }

    fn state(dir: &Path) -> Arc<MediaState> {
        MediaState::for_test(dir.join("cache"), Arc::new(super::super::FakeFetch::default()))
    }

    #[test]
    fn a_drop_is_taken_once_on_its_own_window_within_a_minute() {
        let drops = DropRegistry::default();
        let t = Instant::now();
        let path = PathBuf::from("/tmp/cat.png");
        drops.record("main", std::slice::from_ref(&path), t);
        // Forged: never dropped.
        assert!(drops.take("main", Path::new("/etc/passwd"), t).is_err());
        // Another window's drop.
        assert!(drops.take("satellite-1", &path, t).is_err());
        assert!(drops.take("main", &path, t + Duration::from_secs(5)).is_ok());
        // Reused.
        assert!(drops.take("main", &path, t + Duration::from_secs(6)).is_err());
        // Expired.
        drops.record("main", std::slice::from_ref(&path), t);
        assert!(drops.take("main", &path, t + DROP_TTL).is_err());
    }

    #[test]
    fn a_token_resolves_once_within_ten_minutes() {
        let tokens = IngestTokens::default();
        let t = Instant::now();
        let a = Attachment::empty("cat");
        assert!(tokens.take("unknown", t).is_err());
        let token = tokens.issue(a.clone(), t);
        assert_eq!(tokens.take(&token, t + Duration::from_secs(60)).unwrap(), a);
        assert!(tokens.take(&token, t).is_err());
        let token = tokens.issue(a, t);
        assert!(tokens.take(&token, t + TOKEN_TTL).is_err());
    }

    #[test]
    fn a_send_that_did_not_go_puts_its_image_back_and_one_that_went_spends_it() {
        let tokens = IngestTokens::default();
        let t = Instant::now();
        let a = Attachment::empty("cat");
        let token = tokens.issue(a.clone(), t);
        let taken = tokens.take(&token, t).unwrap();
        // Refused: the retry sends the same image under the same token.
        tokens.settle(&token, taken, false, t);
        let taken = tokens.take(&token, t + Duration::from_secs(5)).unwrap();
        assert_eq!(taken, a);
        // Sent: spent.
        tokens.settle(&token, taken, true, t);
        assert!(tokens.take(&token, t).is_err());
    }

    #[test]
    fn a_dropped_png_is_cached_and_named_by_its_file() {
        let dir = tempfile::tempdir().unwrap();
        let media = state(dir.path());
        let (drops, tokens) = (DropRegistry::default(), IngestTokens::default());
        let path = dir.path().join("cat.png");
        std::fs::write(&path, png()).unwrap();
        let t = Instant::now();
        drops.record("main", std::slice::from_ref(&path), t);
        let image = ingest_drop(&media, &drops, &tokens, "main", &path, t).unwrap();
        assert_eq!((image.alt.as_str(), image.mime.as_str()), ("cat.png", "image/png"));
        assert!(image.preview.starts_with("data:image/png;base64,"));
        let a = tokens.take(&image.token, t).unwrap();
        assert_eq!(a.state, "cached");
        assert!(media.dir().join(a.sha256.unwrap()).is_file());
        // The same path again is a reuse.
        assert!(ingest_drop(&media, &drops, &tokens, "main", &path, t).is_err());
    }

    #[test]
    fn a_pasted_photo_is_kept_without_its_location_and_hashed_as_stripped() {
        use sha2::{Digest, Sha256};
        let segment = |marker: u8, payload: &[u8]| {
            let mut s = vec![0xff, marker];
            s.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
            s.extend_from_slice(payload);
            s
        };
        let jpeg = |exif: Option<&[u8]>| {
            let mut d = vec![0xff, 0xd8];
            if let Some(e) = exif {
                d.extend(segment(0xe1, e));
            }
            d.extend(segment(0xc0, &[8, 0, 3, 0, 2, 1, 1, 0x11, 0]));
            d.extend(segment(0xda, &[1, 1, 0, 0, 0x3f, 0]));
            d.extend_from_slice(&[0x12, 0x34, 0xff, 0xd9]);
            d
        };
        let with_gps = jpeg(Some(b"Exif\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0GPS:59.9,10.7"));
        let plain = jpeg(None);
        let dir = tempfile::tempdir().unwrap();
        let media = state(dir.path());
        let tokens = IngestTokens::default();
        let t = Instant::now();
        let image = ingest_paste(&media, &tokens, with_gps.clone(), t).unwrap();
        let a = tokens.take(&image.token, t).unwrap();
        let sha = a.sha256.clone().unwrap();
        assert_eq!(sha, format!("{:x}", Sha256::digest(&plain)));
        assert_eq!(std::fs::read(media.dir().join(&sha)).unwrap(), plain);
        assert_eq!(a.bytes, Some(plain.len() as u64));
        // The same photo without the metadata is the same cached file.
        let again = ingest_paste(&media, &tokens, plain, t).unwrap();
        assert_eq!(tokens.take(&again.token, t).unwrap().sha256, Some(sha));
        assert!(!image.preview.contains("GPS"));
    }

    #[test]
    fn an_undropped_path_is_never_read() {
        let dir = tempfile::tempdir().unwrap();
        let media = state(dir.path());
        let (drops, tokens) = (DropRegistry::default(), IngestTokens::default());
        let path = dir.path().join("cat.png");
        std::fs::write(&path, png()).unwrap();
        let e = ingest_drop(&media, &drops, &tokens, "main", &path, Instant::now()).unwrap_err();
        assert_eq!(e, "not a dropped file");
    }

    #[test]
    fn svg_tiff_renamed_and_oversize_files_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let media = state(dir.path());
        let (drops, tokens) = (DropRegistry::default(), IngestTokens::default());
        let t = Instant::now();
        let mut big = png();
        big.resize(MAX_BYTES + 1, 0);
        for (name, bytes, want) in [
            ("a.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>".to_vec(), "Only PNG"),
            ("a.tiff", b"II*\0\x08\0\0\0".to_vec(), "Only PNG"),
            ("notes.png", b"just some text".to_vec(), "Only PNG"),
            ("big.png", big, "over 8 MB"),
        ] {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            drops.record("main", std::slice::from_ref(&path), t);
            let e = ingest_drop(&media, &drops, &tokens, "main", &path, t).unwrap_err();
            assert!(e.contains(want), "{name}: {e}");
        }
    }

    #[test]
    fn a_folder_or_a_pipe_is_refused_without_blocking() {
        let dir = tempfile::tempdir().unwrap();
        let media = state(dir.path());
        let (drops, tokens) = (DropRegistry::default(), IngestTokens::default());
        let t = Instant::now();
        let folder = dir.path().join("folder.png");
        std::fs::create_dir(&folder).unwrap();
        let mut paths = vec![folder];
        #[cfg(unix)]
        {
            let fifo = dir.path().join("pipe.png");
            let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
            paths.push(fifo);
        }
        for path in paths {
            drops.record("main", std::slice::from_ref(&path), t);
            assert!(ingest_drop(&media, &drops, &tokens, "main", &path, t).is_err());
        }
    }

    #[test]
    fn a_pasted_png_is_accepted_and_pasted_svg_refused() {
        let dir = tempfile::tempdir().unwrap();
        let media = state(dir.path());
        let tokens = IngestTokens::default();
        let t = Instant::now();
        let image = ingest_paste(&media, &tokens, png(), t).unwrap();
        assert_eq!(image.alt, PASTED_ALT);
        assert_eq!((image.width, image.height), (2, 3));
        assert!(ingest_paste(&media, &tokens, b"<svg/>".to_vec(), t).is_err());
    }
}
