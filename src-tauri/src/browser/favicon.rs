// SPDX-License-Identifier: MIT
//! Favicons: the small icon a site names for its pages, shown on the Browser tab, in the address
//! bar's suggestions, in History and on bookmarks. The engine reports a page's icon URLs; the
//! first http(s) one is fetched (at most 256 KB, 5 s), kept as a data URL per host beside the
//! profile (`browser.noindex/favicons/`), for 30 days, at most 20 MB in all (oldest go first).
//! The UI hears `browser:favicon {host, dataUrl}` and asks for a host's with `browser_favicon`; the
//! webview never fetches an icon itself. Clear browsing data (either choice) empties the folder,
//! since the icons name the sites visited, and every window forgets the ones it holds.
//!
//! Calls are written by path where the X1 census guard counts ambiguous method calls.
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Runtime};

pub const FAVICON_EVENT: &str = "browser:favicon";
const DIR: &str = "favicons";
const MAX_BYTES: usize = 256 * 1024;
const TOTAL_CAP: u64 = 20 * 1024 * 1024;
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);

/// The hosts whose icon is being read or fetched: one at a time per host, however many tabs show
/// it or however often a page names its icons.
static FETCHING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// One client for every icon fetch: one connection pool, one timeout.
fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    OnceLock::get_or_init(&CLIENT, || {
        Result::unwrap_or_default(reqwest::Client::builder().timeout(FETCH_TIMEOUT).build())
    })
}

/// Takes `host` for one fetch, or `None` when one is already under way; dropped, it lets go.
struct Fetching(String);

impl Fetching {
    fn take(host: &str) -> Option<Self> {
        let mut fetching = Result::unwrap(Mutex::lock(&FETCHING));
        bool::then(BTreeSet::insert(&mut *fetching, String::from(host)), || Self(String::from(host)))
    }
}

impl Drop for Fetching {
    fn drop(&mut self) {
        BTreeSet::remove(&mut *Result::unwrap(Mutex::lock(&FETCHING)), &self.0);
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FaviconEvent {
    host: String,
    data_url: String,
}

/// The folder favicons are kept in.
pub(crate) fn dir(root: &Path) -> PathBuf {
    root.join(DIR)
}

/// One host's file: a hash of the host, so no host string reaches the file system.
fn file(root: &Path, host: &str) -> PathBuf {
    let digest = Sha256::digest(host.as_bytes());
    let name: String = Iterator::collect(Iterator::map(
        Iterator::take(<[u8]>::iter(digest.as_slice()), 8),
        |b| format!("{b:02x}"),
    ));
    dir(root).join(format!("{name}.txt"))
}

/// The host of an http(s) URL, lowercased; `None` for anything else.
pub(crate) fn host_of(url: &str) -> Option<String> {
    let parsed = Result::ok(url::Url::parse(url))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    parsed.host_str().map(str::to_ascii_lowercase)
}

/// A host's kept icon, while it is fresh.
pub(crate) fn read(root: &Path, host: &str) -> Option<String> {
    let path = file(root, host);
    let modified = Result::ok(std::fs::metadata(&path).and_then(|m| m.modified()))?;
    let age = Result::ok(SystemTime::now().duration_since(modified))?;
    if age > MAX_AGE {
        return None;
    }
    Result::ok(std::fs::read_to_string(path))
}

/// Keeps `bytes` (of type `mime`) as `host`'s icon and returns its data URL.
pub(crate) fn store(root: &Path, host: &str, mime: &str, bytes: &[u8]) -> Result<String, String> {
    if <[u8]>::len(bytes) > MAX_BYTES {
        return Err("favicon too large".into());
    }
    let data_url = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    );
    std::fs::create_dir_all(dir(root)).map_err(|e| e.to_string())?;
    std::fs::write(file(root, host), &data_url).map_err(|e| e.to_string())?;
    evict(root);
    Ok(data_url)
}

/// Drops icons past [`MAX_AGE`], then the oldest until the folder fits [`TOTAL_CAP`].
fn evict(root: &Path) {
    let Ok(entries) = std::fs::read_dir(dir(root)) else {
        return;
    };
    let now = SystemTime::now();
    let mut files: Vec<(SystemTime, u64, PathBuf)> =
        Iterator::collect(Iterator::filter_map(entries, |e| {
            let e = Result::ok(e)?;
            let meta = Result::ok(e.metadata())?;
            Some((Result::ok(meta.modified())?, meta.len(), e.path()))
        }));
    // An icon too old to show is never read again: it goes, so nothing stale stays on disk.
    Vec::retain(&mut files, |(at, _, path)| {
        let expired = now.duration_since(*at).is_ok_and(|age| age > MAX_AGE);
        !(expired && std::fs::remove_file(path).is_ok())
    });
    let mut total: u64 = Iterator::sum(Iterator::map(<[_]>::iter(&files), |f| f.1));
    files.sort_by_key(|f| f.0);
    for (_, len, path) in files {
        if total <= TOTAL_CAP {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

/// Empties the favicon folder (Clear browsing data), and tells every window to forget the icons it
/// holds (`browser:favicon` with `cleared`).
pub(crate) fn clear<R: Runtime>(app: &AppHandle<R>, root: &Path) {
    remove_all(root);
    let _ = app.emit(FAVICON_EVENT, serde_json::json!({ "cleared": true }));
}

fn remove_all(root: &Path) {
    let _ = std::fs::remove_dir_all(dir(root));
}

/// The image type of a fetched icon: the server's, else from the URL's extension.
fn mime_of(content_type: Option<&str>, url: &str) -> Option<String> {
    if let Some(ct) = content_type {
        let ct = str::trim(str::split(ct, ';').next().unwrap_or_default());
        if str::starts_with(ct, "image/") {
            return Some(String::from(ct));
        }
    }
    let lower = str::to_ascii_lowercase(url);
    let path = str::split(&lower, ['?', '#']).next().unwrap_or_default();
    let ext = [
        (".ico", "image/x-icon"),
        (".png", "image/png"),
        (".svg", "image/svg+xml"),
        (".gif", "image/gif"),
        (".jpg", "image/jpeg"),
        (".webp", "image/webp"),
    ];
    for (e, m) in ext {
        if str::ends_with(path, e) {
            return Some(String::from(m));
        }
    }
    None
}

async fn fetch(url: &str) -> Result<(String, Vec<u8>), String> {
    let response = client().get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("favicon fetch: {}", response.status()));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| Result::ok(v.to_str()))
        .map(String::from);
    let mime = mime_of(content_type.as_deref(), url).ok_or("not an image")?;
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("favicon too large".into());
    }
    Ok((mime, bytes.to_vec()))
}

/// The engine named `icon_urls` for the page of tab `key`: its host's icon is fetched (unless one
/// is fresh) and kept, and the UI hears it.
#[cfg_attr(
    not(all(target_os = "macos", feature = "browser-engine")),
    allow(dead_code)
)]
pub(crate) fn page_icons<R: Runtime>(app: &AppHandle<R>, key: &str, icon_urls: Vec<String>) {
    let page = {
        let tabs = super::shared().tabs.lock().unwrap();
        tabs.get(key).map(|t| t.state.url.clone())
    };
    let Some(host) = page.as_deref().and_then(host_of) else {
        return;
    };
    let mut icon = None;
    for url in icon_urls {
        if host_of(&url).is_some() {
            icon = Some(url);
            break;
        }
    }
    let Some(icon) = icon else { return };
    let Some(fetching) = Fetching::take(&host) else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _fetching = fetching;
        let Ok(root) = super::profile::root_for(&app) else {
            return;
        };
        if let Some(data_url) = read(&root, &host) {
            let _ = app.emit(FAVICON_EVENT, FaviconEvent { host, data_url });
            return;
        }
        match fetch(&icon).await {
            Ok((mime, bytes)) => {
                if let Ok(data_url) = store(&root, &host, &mime, &bytes) {
                    let _ = app.emit(FAVICON_EVENT, FaviconEvent { host, data_url });
                }
            }
            Err(e) => log::debug!(target: "browser", "no favicon for {host}: {e}"),
        }
    });
}

/// A host's kept icon as a data URL, or `None` until one has been seen.
#[tauri::command]
pub async fn browser_favicon(app: AppHandle, host: String) -> Result<Option<String>, String> {
    let root = super::profile::root_for(&app)?;
    Ok(read(&root, &str::to_ascii_lowercase(&host)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_of_web_pages_only() {
        assert_eq!(
            host_of("https://Example.com/a?b").as_deref(),
            Some("example.com")
        );
        assert_eq!(host_of("http://x.test:8080/").as_deref(), Some("x.test"));
        assert_eq!(host_of("file:///etc/hosts"), None);
        assert_eq!(host_of("not a url"), None);
    }

    #[test]
    fn a_stored_icon_reads_back_as_a_data_url_and_clear_empties_it() {
        let dir = tempfile::tempdir().unwrap();
        let url = store(dir.path(), "example.com", "image/png", b"\x89PNG").unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        assert_eq!(
            read(dir.path(), "example.com").as_deref(),
            Some(url.as_str())
        );
        assert_eq!(read(dir.path(), "other.com"), None);
        remove_all(dir.path());
        assert_eq!(read(dir.path(), "example.com"), None);
    }

    #[test]
    fn an_expired_icon_leaves_the_disk_at_the_next_store() {
        let dir = tempfile::tempdir().unwrap();
        store(dir.path(), "old.example", "image/png", b"\x89PNG").unwrap();
        let old = file(dir.path(), "old.example");
        let long_ago = SystemTime::now() - MAX_AGE - Duration::from_secs(60);
        std::fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(long_ago)
            .unwrap();
        store(dir.path(), "new.example", "image/png", b"\x89PNG").unwrap();
        assert!(!old.exists());
        assert!(file(dir.path(), "new.example").exists());
    }

    #[test]
    fn too_large_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        assert!(store(
            dir.path(),
            "big.test",
            "image/png",
            &vec![0u8; MAX_BYTES + 1]
        )
        .is_err());
    }

    #[test]
    fn one_fetch_per_host_at_a_time() {
        let first = Fetching::take("one.test").expect("free");
        assert!(Fetching::take("one.test").is_none(), "a second fetch of the same host waits");
        assert!(Fetching::take("two.test").is_some(), "another host is free");
        drop(first);
        assert!(Fetching::take("one.test").is_some(), "free again once the fetch is done");
    }

    #[test]
    fn the_type_comes_from_the_server_else_the_extension() {
        assert_eq!(
            mime_of(Some("image/png; charset=x"), "https://a/f").as_deref(),
            Some("image/png")
        );
        assert_eq!(
            mime_of(Some("text/html"), "https://a/favicon.ico").as_deref(),
            Some("image/x-icon")
        );
        assert_eq!(mime_of(None, "https://a/page"), None);
    }
}
