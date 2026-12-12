// SPDX-License-Identifier: MIT
//! The dispatcher's tests: the reply envelope and its refusals table, the shared target, the
//! window resolver over the live registry, one write per verb, and the cargo half of the gesture
//! table check.

use super::*;
use crate::domain::Principal;
use crate::groups::ops::parse_op;
use crate::groups::shape::OwnerKind;
use crate::windows::registry::test_host::Recorder;
use crate::windows::target::MainOnly;
use proc_macro2::{Delimiter, TokenStream, TokenTree};
use serde_json::json;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

const ORG: &str = "acme/ctx";

fn store(home: &Path) -> GroupStore {
    GroupStore::at(home, &Principal::from(42u64), ORG, true).unwrap()
}

fn group(id: &str) -> GroupFileRef {
    GroupFileRef {
        owner: OwnerKind::Group,
        id: id.into(),
    }
}

/// Every file under `root` with its bytes.
fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut seen = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(at) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&at) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else {
                let bytes = std::fs::read(&path).unwrap_or_default();
                seen.insert(path.strip_prefix(root).unwrap().to_path_buf(), bytes);
            }
        }
    }
    seen
}

// ---- The probe verb: runs one kit op, never registered as a tool.

/// The probe's args: one kit op, and where it lands.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProbeArgs {
    op: Value,
    #[serde(default)]
    target: VerbTarget,
}

struct ProbeVerb;

thread_local! {
    /// Runs inside each reduce, before the write: a test's racing commit or its lock check.
    static DURING_REDUCE: RefCell<Option<Box<dyn FnMut()>>> = RefCell::new(None);
    /// The window label and head each reduce saw.
    static REDUCED: RefCell<Vec<(String, Option<SavedNode>)>> = const { RefCell::new(Vec::new()) };
}

impl TileVerb for ProbeVerb {
    const NAME: &'static str = "probe";
    type Args = ProbeArgs;

    fn target(args: &ProbeArgs) -> Option<&VerbTarget> {
        Some(&args.target)
    }

    fn reduce(
        head: Option<&SavedNode>,
        args: &ProbeArgs,
        window: &str,
    ) -> Result<Vec<KitOp>, Reply> {
        REDUCED.with(|seen| seen.borrow_mut().push((window.to_owned(), head.cloned())));
        DURING_REDUCE.with(|hook| {
            if let Some(hook) = hook.borrow_mut().as_mut() {
                hook();
            }
        });
        let op = parse_op(&args.op).map_err(|why| Reply::Validation { message: why })?;
        Ok(vec![op])
    }

    fn result(placed: &Placed) -> Value {
        json!({ "rev": placed.rev })
    }
}

fn during_reduce(hook: impl FnMut() + 'static) {
    DURING_REDUCE.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
}

fn reduced() -> Vec<(String, Option<SavedNode>)> {
    REDUCED.with(|seen| std::mem::take(&mut *seen.borrow_mut()))
}

fn probe(
    store: &GroupStore,
    tiles: bool,
    registry: &WindowRegistry,
    raw: Value,
) -> Result<Reply, String> {
    dispatch::<ProbeVerb>(store, tiles, registry, &MainOnly, "s1", &group("main"), raw)
}

fn place(id: &str) -> Value {
    json!({ "op": { "op": "place", "leafId": id } })
}

fn person(label: &str, base_rev: u64, op: Value) -> StoreWrite {
    StoreWrite {
        writer: Writer::Person {
            window: label.into(),
        },
        base_rev,
        owner: OwnerKind::Group,
        ops: vec![parse_op(&op).unwrap()],
    }
}

// ---- AC 2: one envelope.

#[test]
fn reply_json_shape_snapshot() {
    let replies = [
        Reply::Ok {
            result: json!({ "rev": 2 }),
        },
        Reply::Validation {
            message: "bad".into(),
        },
        Reply::refused(
            RefusalReason::NoSuchWindow,
            Some(Fix::Windows {
                windows: vec![1, 2],
            }),
        ),
        Reply::Refused {
            reason: RefusalReason::FlagOff,
            message: "off".into(),
            fix: Some(Fix::Confirm { confirm: true }),
        },
        Reply::refused(RefusalReason::WindowsUnavailable, None),
        Reply::Deferred {
            reason: "asks".into(),
            message: "waits".into(),
        },
    ];
    let shown = serde_json::to_value(&replies).unwrap();
    let snapshot = json!([
        { "status": "ok", "result": { "rev": 2 } },
        { "status": "validation", "message": "bad" },
        {
            "status": "refused",
            "reason": "noSuchWindow",
            "message": RefusalReason::NoSuchWindow.refusal_text(),
            "fix": { "windows": [1, 2] }
        },
        { "status": "refused", "reason": "flagOff", "message": "off", "fix": { "confirm": true } },
        {
            "status": "refused",
            "reason": "windowsUnavailable",
            "message": RefusalReason::WindowsUnavailable.refusal_text()
        },
        { "status": "deferred", "reason": "asks", "message": "waits" }
    ]);
    assert_eq!(shown, snapshot);
    let back: Vec<Reply> = serde_json::from_value(shown).unwrap();
    assert_eq!(back, replies);
}

#[test]
fn refusal_table_matches_enum_one_to_one() {
    let table: BTreeMap<String, Value> = serde_json::from_str(REFUSALS).unwrap();
    let keys: Vec<&str> = table.keys().map(String::as_str).collect();
    let mut reasons: Vec<&str> = RefusalReason::ALL.iter().map(|r| r.table_key()).collect();
    reasons.sort_unstable();
    assert_eq!(keys, reasons);
    for reason in RefusalReason::ALL {
        let entry = &table[reason.table_key()];
        assert_eq!(entry["fix"].as_str(), reason.fix_kind(), "{reason:?}");
        assert!(!reason.refusal_text().trim().is_empty(), "{reason:?}");
        assert_eq!(reason.refusal_text(), entry["text"].as_str().unwrap());
        assert_eq!(
            serde_json::to_value(reason).unwrap(),
            json!(reason.table_key())
        );
    }
    assert_eq!(refusal_table().len(), RefusalReason::ALL.len());
}

#[test]
fn refusal_table_holds_the_tile_and_permission_reasons() {
    let keys: Vec<&str> = RefusalReason::ALL.iter().map(|r| r.table_key()).collect();
    assert_eq!(
        keys,
        [
            "noSuchWindow",
            "windowsUnavailable",
            "flagOff",
            "shownIn",
            "noOpenAsk",
            "staleAsk",
            "unknownChoice",
            "personOnly",
            "cliOnly",
            "remoteSession",
            "ownLaunchChain",
            "otherTeam",
            "noCallerTab",
            "notAgentLaunch",
            "sessionHeld",
            "askOpen",
            "askMismatch",
            "pinFirst",
        ]
    );
}

/// An agent's input into an asking session is refused in the words the host's refusal
/// carries, so the local and remote replies read the same.
#[test]
fn ask_open_reads_as_the_hosts_refusal() {
    assert_eq!(
        RefusalReason::AskOpen.table_key(),
        codesense_pty_core::domain::ASK_OPEN
    );
    assert_eq!(
        RefusalReason::AskOpen.refusal_text(),
        codesense_pty_core::domain::ASK_OPEN_MESSAGE
    );
}

#[test]
fn an_unknown_choice_lists_the_choices() {
    let reply = Reply::refused(
        RefusalReason::UnknownChoice,
        Some(Fix::Choices {
            choices: vec!["allow-once".into(), "deny".into()],
        }),
    );
    let shown = serde_json::to_value(&reply).unwrap();
    assert_eq!(
        shown,
        json!({
            "status": "refused",
            "reason": "unknownChoice",
            "message": RefusalReason::UnknownChoice.refusal_text(),
            "fix": { "choices": ["allow-once", "deny"] }
        })
    );
    assert_eq!(serde_json::from_value::<Reply>(shown).unwrap(), reply);
}

// ---- AC 3: one shared target.

/// `open_workspace`'s shape: its `target` is a string, so `window` is top-level.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenWorkspaceShape {
    #[allow(dead_code)]
    target: String,
    #[serde(default)]
    window: Option<WindowChoice>,
}

/// What `window` parses to, or `None` when it is refused; `absent` leaves it out.
fn cases() -> Vec<(&'static str, Option<Value>, Option<Option<WindowChoice>>)> {
    vec![
        ("omitted", None, Some(None)),
        ("null", Some(Value::Null), Some(None)),
        ("2", Some(json!(2)), Some(Some(WindowChoice::Number(2)))),
        ("new", Some(json!("new")), Some(Some(WindowChoice::New))),
        ("0", Some(json!(0)), None),
        ("x", Some(json!("x")), None),
        ("2.5", Some(json!(2.5)), None),
        ("-1", Some(json!(-1)), None),
        ("New", Some(json!("New")), None),
        ("too big", Some(json!(u64::from(u32::MAX) + 1)), None),
    ]
}

#[test]
fn target_parses_omitted_null_number_new_and_refuses_the_rest() {
    for (name, window, expected) in cases() {
        let mut target = json!({});
        if let Some(window) = &window {
            target["window"] = window.clone();
        }
        let direct = serde_json::from_value::<VerbTarget>(target.clone()).ok();
        assert_eq!(direct.map(|t| t.window), expected, "VerbTarget, {name}");

        let mut args = place("ws-a");
        args["target"] = target;
        let embedded = serde_json::from_value::<ProbeArgs>(args).ok();
        assert_eq!(
            embedded.map(|a| a.target.window),
            expected,
            "probe target, {name}"
        );

        let mut open = json!({ "target": "story:x" });
        if let Some(window) = window {
            open["window"] = window;
        }
        let top = serde_json::from_value::<OpenWorkspaceShape>(open).ok();
        assert_eq!(
            top.map(|o| o.window),
            expected,
            "open_workspace window, {name}"
        );
    }
}

#[test]
fn target_refuses_an_unknown_field() {
    assert!(serde_json::from_value::<VerbTarget>(json!({ "window": 1, "pane": 2 })).is_err());
    let mut args = place("ws-a");
    args["target"] = json!({ "windw": 2 });
    assert!(serde_json::from_value::<ProbeArgs>(args).is_err());
}

#[test]
fn target_refused_by_dispatch_is_validation_and_writes_nothing() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    let before = snapshot(home.path());
    for window in [json!(0), json!("x"), json!(2.5)] {
        let mut raw = place("ws-a");
        raw["target"] = json!({ "window": window });
        let reply = probe(&s, true, &WindowRegistry::new(), raw).unwrap();
        assert!(matches!(reply, Reply::Validation { .. }), "{reply:?}");
    }
    assert_eq!(snapshot(home.path()), before);
}

// ---- AC 4: one window resolver.

struct Focus(&'static str);

impl FocusSource for Focus {
    fn focused_window(&self) -> Option<String> {
        Some(self.0.to_owned())
    }

    fn last_focused_window(&self) -> Option<String> {
        None
    }
}

/// `main`, a ready satellite `sat-1` and a pending `sat-2`.
fn two_windows(host: &Recorder) -> WindowRegistry {
    let registry = WindowRegistry::new();
    registry.add_satellite(host, "sat-1").unwrap();
    registry.set_pending(host, "sat-1", false).unwrap();
    registry.add_satellite(host, "sat-2").unwrap();
    registry
}

fn number_of(registry: &WindowRegistry, label: &str) -> u32 {
    Locked::number_of(&WindowRegistry::locked(registry), label).unwrap()
}

#[test]
fn resolve_window_none_uses_focused() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    assert_eq!(
        resolve_window(&registry, &MainOnly, None),
        Ok("main".into())
    );
    assert_eq!(
        resolve_window(&registry, &Focus("sat-1"), None),
        Ok("sat-1".into())
    );
    // A pending focused window isn't ready: the default falls through to main.
    assert_eq!(
        resolve_window(&registry, &Focus("sat-2"), None),
        Ok("main".into())
    );
}

#[test]
fn resolve_window_one_is_main() {
    let registry = WindowRegistry::new();
    assert_eq!(
        resolve_window(&registry, &MainOnly, Some(WindowChoice::Number(1))),
        Ok("main".into())
    );
}

#[test]
fn resolve_window_two_ready_via_add_satellite() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    let n = number_of(&registry, "sat-1");
    assert_eq!(
        resolve_window(&registry, &MainOnly, Some(WindowChoice::Number(n))),
        Ok("sat-1".into())
    );
}

#[test]
fn resolve_window_missing_refuses_with_ready_numbers() {
    assert_eq!(
        resolve_window(
            &WindowRegistry::new(),
            &MainOnly,
            Some(WindowChoice::Number(2))
        ),
        Err(Reply::refused(
            RefusalReason::NoSuchWindow,
            Some(Fix::Windows { windows: vec![1] })
        ))
    );
    let host = Recorder::default();
    let registry = two_windows(&host);
    let ready = number_of(&registry, "sat-1");
    assert_eq!(
        resolve_window(&registry, &MainOnly, Some(WindowChoice::Number(9))),
        Err(Reply::refused(
            RefusalReason::NoSuchWindow,
            Some(Fix::Windows {
                windows: vec![1, ready]
            })
        ))
    );
}

#[test]
fn resolve_window_pending_satellite_not_listed() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    let pending = number_of(&registry, "sat-2");
    let ready = number_of(&registry, "sat-1");
    assert_eq!(
        resolve_window(&registry, &MainOnly, Some(WindowChoice::Number(pending))),
        Err(Reply::refused(
            RefusalReason::NoSuchWindow,
            Some(Fix::Windows {
                windows: vec![1, ready]
            })
        ))
    );
}

#[test]
fn resolve_window_new_refuses_windows_unavailable() {
    let reply = resolve_window(&WindowRegistry::new(), &MainOnly, Some(WindowChoice::New));
    assert_eq!(
        reply,
        Err(Reply::refused(RefusalReason::WindowsUnavailable, None))
    );
    let shown = serde_json::to_value(reply.unwrap_err()).unwrap();
    assert!(shown.get("fix").is_none());
}

#[test]
fn resolve_window_drops_registry_lock_before_store() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    let host = Recorder::default();
    let registry = std::sync::Arc::new(two_windows(&host));
    let n = number_of(&registry, "sat-1");
    let locked_during_reduce = std::rc::Rc::new(std::cell::Cell::new(None));
    {
        let registry = std::sync::Arc::clone(&registry);
        let seen = std::rc::Rc::clone(&locked_during_reduce);
        during_reduce(move || seen.set(Some(WindowRegistry::is_locked(&registry))));
    }
    let mut raw = place("ws-a");
    raw["target"] = json!({ "window": n });
    let reply = probe(&s, true, &registry, raw).unwrap();
    during_reduce(|| {});
    assert_eq!(
        reply,
        Reply::Ok {
            result: json!({ "rev": 1 })
        }
    );
    assert_eq!(locked_during_reduce.get(), Some(false));
    assert_eq!(reduced()[0].0, "sat-1");
}

/// The production sources under `src/`, test files left out.
fn production_sources() -> Vec<(PathBuf, String)> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut out = vec![];
    let mut stack = vec![root.clone()];
    while let Some(at) = stack.pop() {
        for entry in std::fs::read_dir(&at).unwrap().flatten() {
            let path = entry.path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if path.is_dir() {
                if name != "tests" {
                    stack.push(path);
                }
            } else if name.ends_with(".rs") && !name.ends_with("tests.rs") {
                let text = std::fs::read_to_string(&path).unwrap();
                out.push((path.strip_prefix(&root).unwrap().to_path_buf(), text));
            }
        }
    }
    out
}

/// One token of a source file, flattened: a group shows as its open and close delimiters.
#[derive(Debug, PartialEq)]
enum Tok {
    Ident(String),
    Punct(char),
    Literal,
}

fn is_cfg_test(tree: Option<&TokenTree>) -> bool {
    matches!(tree, Some(TokenTree::Group(group))
        if group.delimiter() == Delimiter::Bracket
            && group.stream().to_string().replace(' ', "") == "cfg(test)")
}

/// The words an item can start with, after its attributes.
const ITEM_KEYWORDS: &[&str] = &[
    "pub",
    "fn",
    "mod",
    "impl",
    "struct",
    "enum",
    "union",
    "trait",
    "type",
    "const",
    "static",
    "use",
    "extern",
    "unsafe",
    "async",
    "macro_rules",
];

/// True when `trees` starts an item: an item keyword, or `pub` (past an optional `(…)`) and then
/// one. A `pub` and then a name is a field.
fn starts_item(trees: &[TokenTree]) -> bool {
    let keyword = |tree: Option<&TokenTree>| match tree {
        Some(TokenTree::Ident(ident)) => {
            let word = ident.to_string();
            word != "pub" && ITEM_KEYWORDS.contains(&word.as_str())
        }
        _ => false,
    };
    match trees.first() {
        Some(TokenTree::Ident(ident)) if ident == "pub" => {
            let visibility = matches!(trees.get(1), Some(TokenTree::Group(group))
                if group.delimiter() == Delimiter::Parenthesis);
            keyword(trees.get(if visibility { 2 } else { 1 }))
        }
        first => keyword(first),
    }
}

fn flatten(stream: TokenStream, out: &mut Vec<Tok>) {
    let trees: Vec<TokenTree> = stream.into_iter().collect();
    let mut i = 0;
    while i < trees.len() {
        if matches!(&trees[i], TokenTree::Punct(p) if p.as_char() == '#')
            && is_cfg_test(trees.get(i + 1))
        {
            i += 2;
            // Past the other attributes, an item keyword says the attribute is on an item: skip
            // the item, up to its first `;` or block. On a field, variant, arm or statement,
            // only the attribute goes.
            let mut at = i;
            while matches!(&trees.get(at), Some(TokenTree::Punct(p)) if p.as_char() == '#')
                && matches!(&trees.get(at + 1), Some(TokenTree::Group(g)) if g.delimiter() == Delimiter::Bracket)
            {
                at += 2;
            }
            let item = starts_item(&trees[at.min(trees.len())..]);
            if item {
                i = at;
                while i < trees.len() {
                    let end = match &trees[i] {
                        TokenTree::Punct(p) => p.as_char() == ';',
                        TokenTree::Group(group) => group.delimiter() == Delimiter::Brace,
                        _ => false,
                    };
                    i += 1;
                    if end {
                        break;
                    }
                }
            }
            continue;
        }
        match &trees[i] {
            TokenTree::Ident(ident) => out.push(Tok::Ident(ident.to_string())),
            TokenTree::Punct(p) => out.push(Tok::Punct(p.as_char())),
            TokenTree::Literal(_) => out.push(Tok::Literal),
            TokenTree::Group(group) => {
                let (open, close) = match group.delimiter() {
                    Delimiter::Brace => (Some('{'), Some('}')),
                    Delimiter::Parenthesis => (Some('('), Some(')')),
                    Delimiter::Bracket => (Some('['), Some(']')),
                    Delimiter::None => (None, None),
                };
                out.extend(open.map(Tok::Punct));
                flatten(group.stream(), out);
                out.extend(close.map(Tok::Punct));
            }
        }
        i += 1;
    }
}

/// The tokens of `text` that a normal build compiles: every `#[cfg(test)]` item is left out,
/// wherever it is, and a file that is `#![cfg(test)]` as a whole has none.
fn production_tokens(text: &str) -> Vec<Tok> {
    let stream: TokenStream = text.parse().expect("the source tokenizes");
    let trees: Vec<TokenTree> = stream.clone().into_iter().collect();
    // The file's inner attributes lead it: `#`, `!`, `[…]` each.
    for attr in trees.chunks(3) {
        let inner = matches!(&attr[0], TokenTree::Punct(p) if p.as_char() == '#')
            && matches!(attr.get(1), Some(TokenTree::Punct(p)) if p.as_char() == '!');
        if !inner {
            break;
        }
        if is_cfg_test(attr.get(2)) {
            return Vec::new();
        }
    }
    let mut out = Vec::new();
    flatten(stream, &mut out);
    out
}

/// True when `text`'s production code names a `WindowChoice::` path.
fn reads_window_choice(text: &str) -> bool {
    production_tokens(text).windows(3).any(|w| {
        w == [
            Tok::Ident("WindowChoice".into()),
            Tok::Punct(':'),
            Tok::Punct(':'),
        ]
    })
}

/// How many `impl … TileVerb for …` blocks `text`'s production code has, through any path to
/// the trait and with any generics.
fn tile_verb_impls(text: &str) -> usize {
    let toks = production_tokens(text);
    let mut count = 0;
    for (at, tok) in toks.iter().enumerate() {
        if *tok != Tok::Ident("impl".into()) {
            continue;
        }
        let mut depth = 0usize;
        let mut last: Option<&str> = None;
        for next in &toks[at + 1..] {
            match next {
                Tok::Punct('<') => depth += 1,
                Tok::Punct('>') => depth = depth.saturating_sub(1),
                Tok::Punct('{' | ';') => break,
                Tok::Ident(name) if depth == 0 && name == "for" => {
                    if last == Some("TileVerb") {
                        count += 1;
                    }
                    break;
                }
                Tok::Ident(name) if depth == 0 => last = Some(name.as_str()),
                _ => {}
            }
        }
    }
    count
}

#[test]
fn source_walk_mutation_skips_only_test_items() {
    let early_test_mod =
        "#[cfg(test)]\nmod t;\nimpl TileVerb for A {}\nfn f() { WindowChoice::New; }";
    assert_eq!(tile_verb_impls(early_test_mod), 1);
    assert!(reads_window_choice(early_test_mod));
    let test_items =
        "#[cfg(test)]\n#[path = \"t.rs\"]\nmod t;\n#[cfg(test)]\nimpl TileVerb for P {}\n\
        #[cfg(test)]\nmod tests { fn f() { WindowChoice::New; } impl TileVerb for Q {} }";
    assert_eq!(tile_verb_impls(test_items), 0);
    assert!(!reads_window_choice(test_items));
    let test_field = "struct S {\n    #[cfg(test)]\n    probe: u8,\n    live: u8,\n}\n\
        impl TileVerb for A {}\nfn f(x: u8) { match x { #[cfg(test)] 0 => {} _ => { WindowChoice::New; } } }";
    assert_eq!(tile_verb_impls(test_field), 1);
    assert!(reads_window_choice(test_field));
    let field_tokens = production_tokens("struct S { #[cfg(test)] probe: u8, live: u8 }");
    assert!(field_tokens.contains(&Tok::Ident("probe".into())));
    assert!(field_tokens.contains(&Tok::Ident("live".into())));
    for text in [
        "struct S { #[cfg(test)] pub probe: u8, pub live: u8 }",
        "struct S { #[cfg(test)] pub(crate) probe: u8, pub(crate) live: u8 }",
    ] {
        assert!(
            production_tokens(text).contains(&Tok::Ident("live".into())),
            "{text}"
        );
    }
    for text in [
        "#[cfg(test)]\npub fn probe() {}\nfn live() {}",
        "#[cfg(test)]\npub(crate) mod probe;\nfn live() {}",
    ] {
        let toks = production_tokens(text);
        assert!(!toks.contains(&Tok::Ident("probe".into())), "{text}");
        assert!(toks.contains(&Tok::Ident("live".into())), "{text}");
    }
    assert_eq!(tile_verb_impls("#![cfg(test)]\nimpl TileVerb for P {}"), 0);
    assert_eq!(
        tile_verb_impls("//! A doc.\n#![allow(dead_code)]\n#![cfg(test)]\nimpl TileVerb for P {}"),
        0
    );
    assert!(!reads_window_choice(
        "// WindowChoice::New\nconst S: &str = \"WindowChoice::New\";"
    ));
}

#[test]
fn tile_verb_impls_mutation_any_path_or_generics() {
    for text in [
        "impl TileVerb for A {}",
        "impl verb::TileVerb for A {}",
        "impl super::verb::TileVerb for A {}",
        "impl crate::groups::verb::TileVerb for A {}",
        "impl<T: Clone> TileVerb for A<T> {}",
        "impl<T> crate::groups::verb::TileVerb for A<T> where T: Send {}",
    ] {
        assert_eq!(tile_verb_impls(text), 1, "{text}");
    }
    for text in [
        "impl A {}",
        "impl Other for A {}",
        "impl TileVerbs for A {}",
        "impl From<TileVerb> for A {}",
        "fn f() -> impl TileVerb { A }",
    ] {
        assert_eq!(tile_verb_impls(text), 0, "{text}");
    }
    assert_eq!(
        tile_verb_impls("impl TileVerb for A {}\nimpl TileVerb for B {}"),
        2
    );
}

#[test]
fn window_single_reader_grep() {
    let sources = production_sources();
    let verb = Path::new("groups").join("verb.rs");
    assert!(
        sources.iter().any(|(path, _)| *path == verb),
        "the walk finds the dispatcher"
    );
    let readers: Vec<&PathBuf> = sources
        .iter()
        .filter(|(path, text)| *path != verb && reads_window_choice(text))
        .map(|(path, _)| path)
        .collect();
    assert!(
        readers.is_empty(),
        "WindowChoice is read outside the dispatcher: {readers:?}"
    );
}

// ---- AC 1: one dispatcher.

#[test]
fn dispatch_writes_once_under_lock() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    let registry = WindowRegistry::new();
    let held_during_reduce = std::rc::Rc::new(std::cell::Cell::new(None));
    {
        let seen = std::rc::Rc::clone(&held_during_reduce);
        during_reduce(move || seen.set(Some(DISPATCH_HELD.with(std::cell::Cell::get))));
    }
    let reply = probe(&s, true, &registry, place("ws-a")).unwrap();
    during_reduce(|| {});
    assert_eq!(
        held_during_reduce.get(),
        Some(true),
        "the reduce runs under DISPATCH"
    );
    assert_eq!(
        reply,
        Reply::Ok {
            result: json!({ "rev": 1 })
        }
    );
    assert_eq!(GroupStore::group_head(&s, "main").unwrap().unwrap().0, 1);
    assert_eq!(reduced(), vec![("main".into(), None)]);

    // The write is the agent's: a person's op on the older base that its key collides with is
    // refused as a collision with session s1.
    let swap = json!({ "op": "swap", "a": "ws-a", "b": "ws-b" });
    s.write(
        "main",
        person("main", 1, json!({ "op": "place", "leafId": "ws-b" })),
    )
    .unwrap();
    let close = json!({ "op": { "op": "close", "leafId": "ws-b" } });
    assert_eq!(
        probe(&s, true, &registry, close).unwrap(),
        Reply::Ok {
            result: json!({ "rev": 3 })
        }
    );
    match GroupStore::write(&s, "main", person("main", 2, swap)) {
        Err(StoreError::Collided(collision)) => assert_eq!(
            collision.agents,
            vec![Writer::Agent {
                session: "s1".into()
            }]
        ),
        other => panic!("expected a collision with the agent's write, got {other:?}"),
    }
}

#[test]
fn dispatch_validation_writes_nothing() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    probe(&s, true, &WindowRegistry::new(), place("ws-a")).unwrap();
    let before = snapshot(home.path());
    for raw in [
        json!({ "op": { "op": "place", "leafId": "ws-b" }, "extra": 1 }),
        json!({ "op": { "op": "nope" } }),
        json!({ "nothing": true }),
    ] {
        let reply = probe(&s, true, &WindowRegistry::new(), raw.clone()).unwrap();
        assert!(
            matches!(reply, Reply::Validation { .. }),
            "{raw}: {reply:?}"
        );
    }
    assert_eq!(snapshot(home.path()), before);
}

#[test]
fn dispatch_refused_writes_nothing() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    let before = snapshot(home.path());
    for window in [json!(2), json!("new")] {
        let mut raw = place("ws-a");
        raw["target"] = json!({ "window": window });
        let reply = probe(&s, true, &WindowRegistry::new(), raw).unwrap();
        assert!(matches!(reply, Reply::Refused { .. }), "{reply:?}");
    }
    assert_eq!(snapshot(home.path()), before);
    assert!(reduced().is_empty(), "a refused window reduces nothing");
}

#[test]
fn dispatch_flag_off_refuses() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    let before = snapshot(home.path());
    let reply = probe(&s, false, &WindowRegistry::new(), place("ws-a")).unwrap();
    assert_eq!(reply, Reply::refused(RefusalReason::FlagOff, None));
    // Even args that don't parse: the flag is checked first.
    let reply = probe(&s, false, &WindowRegistry::new(), json!(null)).unwrap();
    assert_eq!(reply, Reply::refused(RefusalReason::FlagOff, None));
    assert_eq!(snapshot(home.path()), before);
}

#[test]
fn dispatch_absent_or_deleted_group_reduces_on_none() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    let registry = WindowRegistry::new();
    probe(&s, true, &registry, place("ws-a")).unwrap();
    let rev = GroupStore::group_head(&s, "main").unwrap().unwrap().0;
    GroupStore::commit(&s, "main", rev, crate::groups::store::Change::Delete).unwrap();
    reduced();
    let reply = probe(&s, true, &registry, place("ws-b")).unwrap();
    assert_eq!(
        reply,
        Reply::Ok {
            result: json!({ "rev": rev + 2 })
        }
    );
    assert_eq!(reduced(), vec![("main".into(), None)]);
}

#[test]
fn dispatch_invalid_op_maps_to_validation() {
    let home = tempdir().unwrap();
    let s = store(home.path());
    let registry = WindowRegistry::new();
    let before = snapshot(home.path());
    // A pin is not a tree op: the store refuses it as an invalid op.
    let pin = json!({ "op": { "op": "pin", "leafId": "ws-a" } });
    let reply = probe(&s, true, &registry, pin).unwrap();
    assert!(matches!(reply, Reply::Validation { .. }), "{reply:?}");
    assert_eq!(snapshot(home.path()), before);
    assert_eq!(
        store_reply(StoreError::InvalidTree("bad".into())),
        Ok(Reply::validation("refused: bad"))
    );
    assert_eq!(
        store_reply(StoreError::NotFound),
        Ok(Reply::validation("no such group"))
    );
    assert_eq!(
        store_reply(StoreError::TilesOff),
        Ok(Reply::refused(RefusalReason::FlagOff, None))
    );
    assert!(store_reply(StoreError::Io("disk".into())).is_err());
    assert!(store_reply(StoreError::Unreadable).is_err());
}

#[test]
fn dispatch_conflict_rereduces_then_errs() {
    for races in [1usize, 3, 4] {
        let home = tempdir().unwrap();
        let s = store(home.path());
        let registry = WindowRegistry::new();
        let racer = store(home.path());
        let left = std::rc::Rc::new(std::cell::Cell::new(races));
        {
            let left = std::rc::Rc::clone(&left);
            let mut n = 0;
            during_reduce(move || {
                if left.get() == 0 {
                    return;
                }
                left.set(left.get() - 1);
                n += 1;
                let base = GroupStore::group_head(&racer, "main")
                    .unwrap()
                    .map_or(0, |(rev, _, _)| rev);
                let op = json!({ "op": "place", "leafId": format!("ws-person-{n}") });
                GroupStore::write(&racer, "main", person("main", base, op)).unwrap();
            });
        }
        let reply = probe(&s, true, &registry, place("ws-agent"));
        during_reduce(|| {});
        let tries = reduced().len();
        if races <= REPLAYS {
            let rev = races as u64 + 1;
            assert_eq!(
                reply,
                Ok(Reply::Ok {
                    result: json!({ "rev": rev })
                }),
                "{races}"
            );
            assert_eq!(tries, races + 1, "{races}");
        } else {
            assert!(reply.is_err(), "{races}: {reply:?}");
            assert_eq!(tries, REPLAYS + 1, "{races}");
            assert_eq!(
                GroupStore::group_head(&s, "main").unwrap().unwrap().0,
                (REPLAYS + 1) as u64,
                "only the person's writes landed"
            );
        }
    }
}

#[test]
fn dispatch_deferred_hook_is_none() {
    assert_eq!(deferred_hook(&[]), None);
    let op = parse_op(&json!({ "op": "place", "leafId": "ws-a" })).unwrap();
    assert_eq!(deferred_hook(&[op]), None);
}

// ---- AC 7: the cargo half of the gesture table check.

fn table() -> Vec<GestureRow> {
    serde_json::from_str(include_str!("../../../tests/fixtures/tile-gestures.json")).unwrap()
}

fn row_mut<'a>(rows: &'a mut [GestureRow], id: &str) -> &'a mut GestureRow {
    rows.iter_mut().find(|row| row.id == id).unwrap()
}

#[test]
fn tile_verb_table_mutation_verb_missing_from_expected_tools() {
    let mut rows = table();
    row_mut(&mut rows, "tile.drop").pending = false;
    let served: Vec<&str> = expected_mcp_tools()
        .into_iter()
        .filter(|tool| *tool != "tile_move")
        .collect();
    assert_eq!(
        verb_table_problems(&rows, TILE_VERBS, &served),
        ["tile.drop: tile_move is not a served tool"]
    );
}

#[test]
fn tile_verb_table_mutation_pending_with_verb() {
    let rows = table();
    let pending: Vec<&str> = rows
        .iter()
        .filter(|row| row.pending && row.verb.as_deref() == Some("group_arrange"))
        .map(|row| row.id.as_str())
        .collect();
    assert!(!pending.is_empty());
    let expected: Vec<String> = pending
        .iter()
        .map(|id| format!("{id}: pending, but group_arrange is a tile verb now; flip the row"))
        .collect();
    assert_eq!(
        verb_table_problems(&rows, &["group_arrange"], &expected_mcp_tools()),
        expected
    );
}

#[test]
fn tile_verb_table_mutation_tile_verb_without_row() {
    assert_eq!(
        verb_table_problems(&table(), &["tile_nope"], &expected_mcp_tools()),
        ["tile_nope: a tile verb no gesture row names"]
    );
}

const EXPECTED_TOOLS_HEAD: &str = "const EXPECTED_MCP_TOOLS: &[&str] = &[";

/// The tool names in `text`'s `EXPECTED_MCP_TOOLS` list, or why they can't be read: the list is
/// missing, unclosed or empty.
fn parse_expected_tools(text: &str) -> Result<Vec<&str>, String> {
    let start = text
        .find(EXPECTED_TOOLS_HEAD)
        .ok_or("no EXPECTED_MCP_TOOLS list")?;
    let body = &text[start + EXPECTED_TOOLS_HEAD.len()..];
    let body = &body[..body
        .find("];")
        .ok_or("EXPECTED_MCP_TOOLS is never closed")?];
    let tools: Vec<&str> = body
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with('"'))
        .map(|line| line.trim_end_matches(',').trim_matches('"'))
        .collect();
    if tools.is_empty() {
        return Err("EXPECTED_MCP_TOOLS names no tool".to_owned());
    }
    Ok(tools)
}

/// The tools `mcp/handler.rs` checks it serves, read from its `EXPECTED_MCP_TOOLS` list as text so
/// this check doesn't edit that file.
fn expected_mcp_tools() -> Vec<&'static str> {
    parse_expected_tools(include_str!("../mcp/handler.rs")).unwrap_or_else(|why| panic!("{why}"))
}

#[test]
fn tile_verb_table_matches_the_served_tools() {
    let served = expected_mcp_tools();
    assert!(served.contains(&"open_terminal_tab"), "{served:?}");
    assert_eq!(
        verb_table_problems(&table(), TILE_VERBS, &served),
        Vec::<String>::new()
    );
}

#[test]
fn expected_tools_parse_mutation_fails_loudly() {
    assert_eq!(
        parse_expected_tools("const OTHER: &[&str] = &[\n    \"a\",\n];"),
        Err("no EXPECTED_MCP_TOOLS list".to_owned())
    );
    assert_eq!(
        parse_expected_tools("const EXPECTED_MCP_TOOLS: &[&str] = &[\n    // none yet\n];"),
        Err("EXPECTED_MCP_TOOLS names no tool".to_owned())
    );
    assert_eq!(
        parse_expected_tools("const EXPECTED_MCP_TOOLS: &[&str] = &[\n    \"a\","),
        Err("EXPECTED_MCP_TOOLS is never closed".to_owned())
    );
    assert_eq!(
        parse_expected_tools("const EXPECTED_MCP_TOOLS: &[&str] = &[\n    \"a\",\n    \"b\",\n];"),
        Ok(vec!["a", "b"])
    );
}

/// Why `texts`' `impl TileVerb` blocks and `verbs` disagree in number, if they do.
fn impl_count_problem(texts: &[&str], verbs: &[&str]) -> Option<String> {
    let impls: usize = texts.iter().map(|text| tile_verb_impls(text)).sum();
    (impls != verbs.len()).then(|| {
        format!(
            "{impls} impl TileVerb but {} in TILE_VERBS; each impl is in TILE_VERBS, once",
            verbs.len()
        )
    })
}

#[test]
fn impl_count_mutation_cases() {
    let one_impl = "impl TileVerb for A {}";
    assert_eq!(
        impl_count_problem(&[one_impl], &[]),
        Some("1 impl TileVerb but 0 in TILE_VERBS; each impl is in TILE_VERBS, once".into())
    );
    assert_eq!(
        impl_count_problem(&[""], &["tile_open"]),
        Some("0 impl TileVerb but 1 in TILE_VERBS; each impl is in TILE_VERBS, once".into())
    );
    assert_eq!(impl_count_problem(&[one_impl, ""], &["tile_open"]), None);
}

#[test]
fn tile_verbs_match_the_impls() {
    let sources = production_sources();
    let texts: Vec<&str> = sources.iter().map(|(_, text)| text.as_str()).collect();
    assert_eq!(impl_count_problem(&texts, TILE_VERBS), None);
    let mut names = TILE_VERBS.to_vec();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), TILE_VERBS.len(), "TILE_VERBS has no duplicate");
    assert!(
        !TILE_VERBS.contains(&ProbeVerb::NAME),
        "the probe is never a tile verb"
    );
}
