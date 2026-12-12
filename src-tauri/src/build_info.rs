// SPDX-License-Identifier: MIT
//! The build id: exactly which build this is, as `build.rs` stamped it (`configure_build_id`).
//! Agents read it from `get_viewer_state`, `codesense_overview` and `who_am_i`; the person sees
//! it on the About line. A part that could not be read at build time is `unknown`.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    /// The app version, as `app_version` reports it.
    pub version: &'static str,
    /// The commit built, 9 hex characters.
    pub sha: &'static str,
    pub branch: &'static str,
    /// When it was built, UTC: `YYYY-MM-DDTHH:MMZ`.
    pub built_at: &'static str,
    /// The cargo features it was built with, e.g. `browser-engine`.
    pub features: Vec<&'static str>,
    /// `debug` or `release`.
    pub profile: &'static str,
}

/// A part `build.rs` stamped, else `unknown` (a build whose script did not stamp it).
macro_rules! stamped {
    ($name:literal) => {
        match option_env!($name) {
            Some(value) if !str::is_empty(value) => value,
            _ => "unknown",
        }
    };
}

/// This build's id.
pub fn current() -> BuildInfo {
    BuildInfo {
        version: env!("CARGO_PKG_VERSION"),
        sha: stamped!("CODESENSE_BUILD_SHA"),
        branch: stamped!("CODESENSE_BUILD_BRANCH"),
        built_at: stamped!("CODESENSE_BUILD_AT"),
        features: Iterator::collect(Iterator::filter(
            str::split(option_env!("CODESENSE_BUILD_FEATURES").unwrap_or(""), ','),
            |f| !str::is_empty(f),
        )),
        profile: stamped!("CODESENSE_BUILD_PROFILE"),
    }
}

/// This build's id as JSON, for the agent reads.
pub fn json() -> serde_json::Value {
    Result::unwrap_or(serde_json::to_value(current()), serde_json::Value::Null)
}

/// The About line's build id.
#[tauri::command]
pub fn get_build_info() -> BuildInfo {
    current()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_build_carries_its_id_or_says_unknown() {
        let id = current();
        assert_eq!(id.version, env!("CARGO_PKG_VERSION"));
        assert!(
            id.sha == "unknown"
                || (str::len(id.sha) == 9 && str::chars(id.sha).all(|c| c.is_ascii_hexdigit())),
            "{}",
            id.sha
        );
        assert!(!str::is_empty(id.branch));
        let at = id.built_at;
        assert!(
            at == "unknown"
                || (str::len(at) == 17 && str::ends_with(at, 'Z') && &at[10..11] == "T"),
            "{at}"
        );
        assert!(
            matches!(id.profile, "debug" | "release" | "unknown"),
            "{}",
            id.profile
        );
        assert!(id
            .features
            .iter()
            .all(|f| !str::is_empty(f) && !str::contains(f, '_')));
    }

    #[test]
    fn the_agent_read_names_every_part() {
        let json = json();
        for key in ["version", "sha", "branch", "builtAt", "features", "profile"] {
            assert!(json.get(key).is_some(), "{key} missing from {json}");
        }
    }
}
