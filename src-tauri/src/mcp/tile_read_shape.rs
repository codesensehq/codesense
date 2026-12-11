// SPDX-License-Identifier: MIT
//! How much of an app tile's published views `tile_read` returns. An app that publishes every
//! cached row (a mail tile's inbox) can make one read hundreds of KB, more than an agent's tool
//! result holds, so by default each view is summarised (its query, row count, selection and
//! state) and each read keeps its tool, args and time without its answer. An agent opts into
//! rows with `views: true` (every view's rows) or `view` (one collection, a window of rows from
//! `offset`, at most `limit`).
//!
//! Calls are written by path (`Value::get`), as the X1 census guard counts ambiguous method calls.
use serde_json::{json, Map, Value};

/// How many rows a `view` window returns when `limit` is not given.
pub(crate) const ROW_WINDOW_DEFAULT: usize = 50;
/// The most rows one `view` window returns.
pub(crate) const ROW_WINDOW_MAX: usize = 200;

/// What the caller asked for.
#[derive(Debug, Default, Clone)]
pub(crate) struct ViewAsk {
    /// Every view's rows, as published.
    pub(crate) all: bool,
    /// One collection's rows, windowed.
    pub(crate) view: Option<String>,
    pub(crate) offset: usize,
    pub(crate) limit: Option<usize>,
}

/// The published snapshot as the caller asked for it.
pub(crate) fn shape(mut snapshot: Value, ask: &ViewAsk) -> Value {
    if ask.all {
        return snapshot;
    }
    if let Some(Value::Object(views)) = Value::get_mut(&mut snapshot, "views") {
        let names: Vec<String> = Iterator::collect(Iterator::cloned(Map::keys(views)));
        for name in names {
            let Some(view) = Map::get_mut(views, &name) else {
                continue;
            };
            let windowed = Option::as_deref(&ask.view) == Some(String::as_str(&name));
            *view = if windowed {
                window(view, ask)
            } else {
                summary(view)
            };
        }
    }
    if let Some(Value::Array(reads)) = Value::get_mut(&mut snapshot, "reads") {
        for read in reads {
            if let Value::Object(read) = read {
                Map::remove(read, "answer");
            }
        }
    }
    if let Value::Object(top) = &mut snapshot {
        Map::insert(
            top,
            "viewsShape".into(),
            json!(if Option::is_some(&ask.view) {
                "window"
            } else {
                "summary"
            }),
        );
    }
    snapshot
}

/// The rows a view holds, or none.
fn rows(view: &Value) -> &[Value] {
    match Value::get(view, "rows") {
        Some(Value::Array(rows)) => rows,
        _ => &[],
    }
}

/// A view with its rows replaced by their count.
fn summary(view: &Value) -> Value {
    let mut out = Map::new();
    for key in ["query", "selected", "state", "publishedAt"] {
        if let Some(value) = Value::get(view, key) {
            Map::insert(&mut out, key.into(), Value::clone(value));
        }
    }
    Map::insert(&mut out, "count".into(), json!(<[Value]>::len(rows(view))));
    Value::Object(out)
}

/// A view with a window of its rows: `offset`, at most `limit` (capped at [`ROW_WINDOW_MAX`]).
fn window(view: &Value, ask: &ViewAsk) -> Value {
    let all = rows(view);
    let limit = Ord::min(
        Option::unwrap_or(ask.limit, ROW_WINDOW_DEFAULT),
        ROW_WINDOW_MAX,
    );
    let start = Ord::min(ask.offset, <[Value]>::len(all));
    let end = Ord::min(start + limit, <[Value]>::len(all));
    let mut out = match summary(view) {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    Map::insert(
        &mut out,
        "rows".into(),
        Value::Array(<[Value]>::to_vec(&all[start..end])),
    );
    Map::insert(&mut out, "offset".into(), json!(start));
    Map::insert(&mut out, "more".into(), json!(end < <[Value]>::len(all)));
    Value::Object(out)
}

/// The reason a tile's elements could not be read, as an agent can act on it. The page's own
/// snapshot answers within its 2 s budget (truncated if need be), so a bare relay timeout means
/// the page never ran the request: it is hidden, still loading or busy.
pub(crate) fn elements_error(message: &str) -> String {
    if message == "timeout" {
        return "timeout: the tile did not answer within 5 s. Its page is likely hidden, still \
                loading or busy; show the tile (or wait) and read again"
            .into();
    }
    String::from(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn published(rows: usize) -> Value {
        let rows: Vec<Value> = (0..rows)
            .map(|i| json!({"id": format!("m{i}"), "subject": "x".repeat(400)}))
            .collect();
        json!({
            "tile": "frame-1",
            "app": "gmail",
            "views": {
                "inbox": {"query": {"label": "INBOX"}, "rows": rows, "selected": "m3", "state": "ready", "publishedAt": 5},
                "labels": {"rows": [{"id": "INBOX"}], "state": "ready"}
            },
            "reads": [{"tool": "search", "args": {"q": "a"}, "at": 4, "answer": {"big": "y".repeat(5000)}}],
            "settings": {"density": "compact"}
        })
    }

    #[test]
    fn by_default_views_are_summaries_and_reads_lose_their_answers() {
        let full = published(2000);
        let full_len = serde_json::to_string(&full).unwrap().len();
        let lean = shape(full, &ViewAsk::default());
        assert_eq!(
            lean["views"]["inbox"],
            json!({"query": {"label": "INBOX"}, "selected": "m3", "state": "ready", "publishedAt": 5, "count": 2000})
        );
        assert_eq!(lean["views"]["labels"]["count"], 1);
        assert!(lean["reads"][0].get("answer").is_none());
        assert_eq!(lean["reads"][0]["tool"], "search");
        assert_eq!(lean["settings"]["density"], "compact");
        assert_eq!(lean["viewsShape"], "summary");
        let lean_len = serde_json::to_string(&lean).unwrap().len();
        // About 900 KB of rows down to well under 1 KB.
        assert!(
            full_len > 800_000 && lean_len < 1_000,
            "{full_len} -> {lean_len}"
        );
    }

    #[test]
    fn a_relay_timeout_says_what_to_do() {
        assert!(elements_error("timeout").starts_with("timeout: the tile did not answer"));
        assert_eq!(
            elements_error("the tile is not open"),
            "the tile is not open"
        );
    }

    #[test]
    fn views_true_returns_everything_as_published() {
        let full = published(3);
        assert_eq!(
            shape(
                full.clone(),
                &ViewAsk {
                    all: true,
                    ..ViewAsk::default()
                }
            ),
            full
        );
    }

    #[test]
    fn a_view_window_returns_rows_from_offset_up_to_limit() {
        let ask = ViewAsk {
            view: Some("inbox".into()),
            offset: 10,
            limit: Some(5),
            ..ViewAsk::default()
        };
        let out = shape(published(100), &ask);
        let inbox = &out["views"]["inbox"];
        assert_eq!(inbox["rows"].as_array().unwrap().len(), 5);
        assert_eq!(inbox["rows"][0]["id"], "m10");
        assert_eq!(inbox["offset"], 10);
        assert_eq!(inbox["more"], true);
        assert_eq!(inbox["count"], 100);
        // The other view stays a summary.
        assert!(out["views"]["labels"].get("rows").is_none());
        assert_eq!(out["viewsShape"], "window");
    }

    #[test]
    fn a_window_is_capped_and_clamped_to_the_rows() {
        let ask = ViewAsk {
            view: Some("inbox".into()),
            offset: 0,
            limit: Some(10_000),
            ..ViewAsk::default()
        };
        assert_eq!(
            shape(published(500), &ask)["views"]["inbox"]["rows"]
                .as_array()
                .unwrap()
                .len(),
            ROW_WINDOW_MAX
        );
        let past = ViewAsk {
            view: Some("inbox".into()),
            offset: 999,
            limit: None,
            ..ViewAsk::default()
        };
        let out = shape(published(20), &past);
        assert_eq!(out["views"]["inbox"]["rows"].as_array().unwrap().len(), 0);
        assert_eq!(out["views"]["inbox"]["more"], false);
    }
}
