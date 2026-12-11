// SPDX-License-Identifier: MIT
//! The Browser tile's history, in the person's built-in `history` collection
//! ([`Collection::history`]): one record per page, kept on this Mac only (the Private scratch
//! repo is never pushed), until the person deletes it.
//!
//! The browser engine records each committed top-level navigation with [`record_visit`]: a new
//! page adds an entry, and a revisit bumps its `visitCount` and `lastVisitedAt` (one entry per
//! address, fragment ignored). Only web pages are recorded: `file:`, `localhost` and the app's
//! own schemes never are. `by` names the agent that drove the visit, or is null for the person.
//! The engine writes as the host; an agent can read the collection but never add, edit or
//! delete an entry (`humanOnly`).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{Actor, Store};

/// Whether the engine records a visit to `url`: a web page (`http:` or `https:`) on a host
/// other than this Mac.
pub(crate) fn is_recordable(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    !matches!(
        parsed.host_str(),
        None | Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    )
}

/// The address a page is recorded under: its URL without the fragment.
pub(crate) fn history_key(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(mut parsed) => {
            parsed.set_fragment(None);
            parsed.into()
        }
        Err(_) => str::to_owned(str::trim(url)),
    }
}

/// The id of a page's entry: the same address always names the same record, so a revisit
/// updates it rather than adding another.
pub(crate) fn history_id(url: &str) -> String {
    let digest = Sha256::digest(history_key(url).as_bytes());
    let hex: String = Iterator::collect(Iterator::map(digest.iter().take(12), |b| {
        format!("{b:02x}")
    }));
    format!("h-{hex}")
}

/// Records a committed visit to `url` at `at` (milliseconds since the epoch), driven by the
/// agent `by` or by the person (`None`). Answers whether anything was recorded: a page that is
/// not recordable ([`is_recordable`]) records nothing.
pub(crate) fn record_visit(
    store: &Store,
    url: &str,
    title: &str,
    by: Option<&str>,
    at: u64,
) -> Result<bool, String> {
    if !is_recordable(url) {
        return Ok(false);
    }
    let key = history_key(url);
    let id = history_id(&key);
    let title = str::trim(title);
    let host = Actor::human();
    // A page seen before is read and updated; reading one that is not there yet adds it.
    if let Ok(was) = store.read(&id) {
        let count = Option::unwrap_or(
            Option::and_then(was.fields.get("visitCount"), Value::as_u64),
            0,
        );
        let mut fields = vec![
            ("visitCount".to_string(), json!(count + 1)),
            ("lastVisitedAt".to_string(), json!(at)),
            ("by".to_string(), by.map_or(Value::Null, |a| json!(a))),
        ];
        if !str::is_empty(title) {
            fields.push(("title".to_string(), json!(title)));
        }
        store.set_fields(&id, &fields, &host, None)?;
    } else {
        let fields = [
            ("url".to_string(), json!(key)),
            ("title".to_string(), json!(title)),
            ("visitedAt".to_string(), json!(at)),
            ("visitCount".to_string(), json!(1)),
            ("lastVisitedAt".to_string(), json!(at)),
            ("by".to_string(), by.map_or(Value::Null, |a| json!(a))),
        ];
        store.create(Some(&id), &fields, "", &host, None)?;
    }
    Ok(true)
}

/// The browser engine's call on each committed top-level navigation: records the visit in the
/// active org's `history`, as the host, at the current time. Answers whether anything was
/// recorded: nothing is with no active org, or for an address [`is_recordable`] refuses.
// Called by the browser engine's load handler, which lands on top of this change.
#[allow(dead_code)]
pub(crate) async fn record_visit_now(
    app: &tauri::AppHandle,
    url: &str,
    title: &str,
    by: Option<&str>,
) -> Result<bool, String> {
    if !is_recordable(url) {
        return Ok(false);
    }
    let Some(org) = crate::commands::move_between_contexts::active_org_slug(app).await else {
        return Ok(false);
    };
    let (home, principal) = crate::commands::route_to_context::resolve_ambient(app).await?;
    let (url, title) = (str::to_owned(url), str::to_owned(title));
    let by = Option::map(by, str::to_owned);
    let at = super::notes::now_millis();
    crate::commands::await_blocking("browser.history", move || {
        let binding = super::binding::Binding::from_context(&home, &principal.into(), &org, None)?;
        let store = binding.resolve(super::schema::HISTORY)?;
        record_visit(&store, &url, &title, Option::as_deref(&by), at)
    })
    .await
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;
    use crate::records::{Collection, Scope};

    /// The history collection in a plain folder (no history repo), as the store tests do.
    fn store(root: &std::path::Path) -> Store {
        let mut collection = Collection::history();
        collection.scope = Scope::Team;
        Store::new(root, collection, None).unwrap()
    }

    #[test]
    fn browser_history_records_only_web_pages() {
        assert!(is_recordable("https://example.com/a"));
        assert!(is_recordable("http://example.com/"));
        for url in [
            "file:///Users/me/notes.md",
            "http://localhost:5173/",
            "http://127.0.0.1:8080/x",
            "tauri://localhost/index.html",
            "about:blank",
            "not a url",
        ] {
            assert!(!is_recordable(url), "{url}");
        }
    }

    #[test]
    fn browser_history_keys_a_page_without_its_fragment() {
        assert_eq!(
            history_key("https://example.com/docs#install"),
            "https://example.com/docs"
        );
        assert_eq!(
            history_id("https://example.com/docs#a"),
            history_id("https://example.com/docs#b")
        );
        assert_ne!(
            history_id("https://a.example/"),
            history_id("https://b.example/")
        );
        assert!(crate::records::is_valid_id(&history_id(
            "https://a.example/"
        )));
    }

    #[test]
    fn browser_history_adds_a_page_once_and_counts_revisits() {
        let tmp = tempdir().unwrap();
        let store = store(tmp.path());
        assert!(record_visit(&store, "https://a.example/", "A", None, 1_000).unwrap());
        assert!(record_visit(&store, "https://a.example/#part", "A again", None, 2_000).unwrap());
        let entries = store.list().unwrap();
        assert_eq!(entries.len(), 1);
        let f = &entries[0].fields;
        assert_eq!(f["url"], json!("https://a.example/"));
        assert_eq!(f["visitedAt"], json!(1_000));
        assert_eq!(f["lastVisitedAt"], json!(2_000));
        assert_eq!(f["visitCount"], json!(2));
        assert_eq!(f["title"], json!("A again"));
        // The person's visit has no `by`: a null field is left out of the record.
        assert!(f.get("by").is_none_or(Value::is_null));
    }

    #[test]
    fn browser_history_marks_the_agent_that_drove_a_visit() {
        let tmp = tempdir().unwrap();
        let store = store(tmp.path());
        record_visit(&store, "https://a.example/", "A", Some("role:atlas"), 1_000).unwrap();
        assert_eq!(store.list().unwrap()[0].fields["by"], json!("role:atlas"));
        record_visit(&store, "https://a.example/", "A", None, 2_000).unwrap();
        let fields = &store.list().unwrap()[0].fields;
        assert!(fields.get("by").is_none_or(Value::is_null));
    }

    #[test]
    fn browser_history_records_nothing_for_a_private_address() {
        let tmp = tempdir().unwrap();
        let store = store(tmp.path());
        assert!(!record_visit(&store, "http://localhost:3000/", "dev", None, 1_000).unwrap());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn browser_history_and_bookmarks_refuse_agent_writes() {
        let tmp = tempdir().unwrap();
        for collection in [Collection::history(), Collection::bookmarks()] {
            let mut collection = collection;
            collection.scope = Scope::Team;
            let store = Store::new(tmp.path(), collection, None).unwrap();
            let agent = Actor::agent("Atlas", Some("tab-1".into()), None);
            let fields = [("url".to_string(), json!("https://a.example/"))];
            let refused = store.create(None, &fields, "", &agent, None).unwrap_err();
            assert!(refused.contains("only a human can add"), "{refused}");
            let made = store
                .create(None, &fields, "", &Actor::human(), None)
                .unwrap();
            let id = made.record.id;
            assert!(store.set_fields(&id, &fields, &agent, None).is_err());
            assert!(store.delete(&id, &agent, None).is_err());
            assert!(store.read(&id).is_ok());
        }
    }
}
