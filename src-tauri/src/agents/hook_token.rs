// SPDX-License-Identifier: MIT
//! The hook token of each tab whose launch wrote one. A launch's own settings run its status
//! and reply hooks with the token, so the agent-state routes take a post for that tab only from
//! them: a process that knows just the tab's id can't hold, clear or replace its ask. The token
//! lives in memory and in the launch's private settings file, never in the PTY's environment or
//! an MCP reply. A tab without one keeps today's tokenless hooks.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use codesense_host_proto::hook::HookToken;

/// A tab's token, and the settings file that hands it to the tab's hooks.
struct Entry {
    /// `None` once the tab's CLI exited: no post is taken until a relaunch mints a new token.
    token: Option<HookToken>,
    settings: PathBuf,
}

static TOKENS: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Default::default);

fn tokens() -> std::sync::MutexGuard<'static, HashMap<String, Entry>> {
    TOKENS.lock().unwrap_or_else(|e| e.into_inner())
}

/// A token no tab holds yet, for a settings body before its file is written.
pub(crate) fn fresh() -> HookToken {
    HookToken::new(&uuid::Uuid::new_v4().simple().to_string())
        .expect("a simple uuid is 32 letters and digits")
}

/// `token` is the one a launch of `session_id` hands its hooks in the settings file at
/// `settings`, in place of any earlier one.
pub(crate) fn hold(session_id: &str, settings: &Path, token: &HookToken) {
    let entry = Entry {
        token: Some(token.clone()),
        settings: settings.to_owned(),
    };
    tokens().insert(session_id.to_owned(), entry);
}

/// [`fresh`], held for `session_id` at `settings`: a relaunch that rewrites the same file
/// mints again.
pub(crate) fn mint(session_id: &str, settings: &Path) -> HookToken {
    let token = fresh();
    hold(session_id, settings, &token);
    token
}

/// `session_id`'s CLI exited: its token admits nothing from now on.
pub(crate) fn revoke(session_id: &str) {
    if let Some(entry) = tokens().get_mut(session_id) {
        entry.token = None;
    }
}

/// `session_id`'s CLI ended while its PTY lives on (an agent launched into a shell): the tab
/// takes tokenless hooks again, as one no launch minted a token for, so a CLI started there by
/// hand drives it. A relaunch mints anew.
pub(crate) fn cli_ended(session_id: &str) {
    tokens().remove(session_id);
}

/// The settings file at `settings` is gone with its tab: drop the tab's entry, unless a later
/// launch's token runs from another file.
pub(crate) fn forget(session_id: &str, settings: &Path) {
    let mut tokens = tokens();
    if tokens
        .get(session_id)
        .is_some_and(|entry| entry.settings == settings)
    {
        tokens.remove(session_id);
    }
}

/// Whether a hook post for `session_id` carrying `presented` is taken: always in a tab without
/// a token, only with its live token in a tab that has one.
pub(crate) fn admits(session_id: &str, presented: Option<&str>) -> bool {
    match tokens().get(session_id) {
        None => true,
        Some(Entry { token: None, .. }) => false,
        Some(Entry {
            token: Some(token), ..
        }) => presented.is_some_and(|presented| token.is_presented(presented)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str) -> PathBuf {
        PathBuf::from(format!("/settings/{name}.json"))
    }

    #[test]
    fn a_tab_without_a_token_takes_every_post() {
        assert!(admits("no-token-tab", None));
        assert!(admits("no-token-tab", Some("0123456789abcdef")));
    }

    #[test]
    fn a_tab_with_a_token_takes_only_posts_carrying_it() {
        let token = mint("token-tab", &file("a"));
        assert!(admits("token-tab", Some(token.as_str())));
        assert!(!admits("token-tab", None));
        assert!(!admits("token-tab", Some("")));
        assert!(!admits(
            "token-tab",
            Some("0123456789abcdef0123456789abcdef")
        ));
        let mut longer = token.as_str().to_owned();
        longer.push('0');
        assert!(!admits("token-tab", Some(&longer)));
        let next = mint("token-tab", &file("a"));
        assert_ne!(next, token, "a relaunch mints a new token");
        assert!(!admits("token-tab", Some(token.as_str())));
        assert!(admits("token-tab", Some(next.as_str())));
        forget("token-tab", &file("a"));
    }

    #[test]
    fn an_exited_tabs_token_takes_nothing_until_a_relaunch() {
        let token = mint("exited-tab", &file("b"));
        revoke("exited-tab");
        assert!(!admits("exited-tab", Some(token.as_str())));
        assert!(!admits("exited-tab", None));
        let relaunched = mint("exited-tab", &file("b"));
        assert!(admits("exited-tab", Some(relaunched.as_str())));
        forget("exited-tab", &file("b"));
        revoke("never-minted-tab");
        assert!(admits("never-minted-tab", None), "revoke adds no entry");
    }

    #[test]
    fn a_tab_whose_cli_ended_takes_tokenless_hooks_again() {
        let token = mint("ended-cli-tab", &file("c"));
        cli_ended("ended-cli-tab");
        assert!(admits("ended-cli-tab", None));
        assert!(admits("ended-cli-tab", Some(token.as_str())));
        let relaunched = mint("ended-cli-tab", &file("c"));
        assert!(!admits("ended-cli-tab", None));
        forget("ended-cli-tab", &file("c"));
        assert!(admits("ended-cli-tab", Some(relaunched.as_str())));
    }

    #[test]
    fn an_old_launchs_file_going_leaves_a_newer_launchs_token() {
        mint("released-tab", &file("old"));
        let new = mint("released-tab", &file("new"));
        forget("released-tab", &file("old"));
        assert!(admits("released-tab", Some(new.as_str())));
        assert!(!admits("released-tab", None));
        forget("released-tab", &file("new"));
        assert!(admits("released-tab", None));
    }
}
