// SPDX-License-Identifier: MIT
/// The grantable capability vocabulary. Peer capabilities remain reserved.
pub const ALL: &[&str] = &[
    "sessions:read",
    "sessions:send",
    "sessions:stop",
    "launch",
    "inbox:read:own",
    "inbox:read:team",
    "inbox:read:all-teams",
    "inbox:write",
    "records:read:own",
    "records:write:own",
    "records:read:team",
    "records:write:team",
    "context:read",
    "context:write",
    "files:read",
    "files:write",
    "routines:read",
    "routines:run",
    "routines:manage",
    "repo:read",
    "repo:write",
    "machines:read",
    "machines:manage",
    "accounts:manage",
    "dashboards:install:private",
    "dashboards:publish:team",
    "terminal:view",
    "terminal:control",
    "commands:run",
    "apps:tile",
    "admin",
];

// Policy: team-safe keeps private and cross-team reach out of team content.
pub const TEAM_EXCLUDED: &[&str] = &[
    "inbox:read:all-teams",
    "records:read:own",
    "records:write:own",
    "accounts:manage",
    "admin",
    "machines:manage",
    "dashboards:install:private",
    "terminal:control",
];
// Policy: messages retain reads and inbox metadata, without other act capabilities.
pub const MESSAGE_EXCLUDED: &[&str] = &[
    "apps:tile",
    "records:write:team",
    "sessions:send",
    "sessions:stop",
    "launch",
    "routines:run",
    "routines:manage",
    "files:write",
    "repo:write",
    "context:write",
];
// Policy: the right pane has full reach; the context-following dock has team reach.
pub const SLOTS: &[&str] = &["right-pane", "dock", "file-nav"];

/// The parameterised family `mcp:call:<server-id>`: a page may call tools on that MCP server
/// (`mcp:call:codesense` for the in-process one). It is open-ended, so it is not in [`ALL`] and
/// no preset grants it wholesale: a page holds only the servers it declares, or the person's
/// per-dashboard override names.
pub const MCP_CALL_PREFIX: &str = "mcp:call:";
/// The grant the `mcp.*` verbs list in the registry. The capability a call needs depends on its
/// `server` argument (`VerbSpec::required_capability`), so this names the family, not one grant.
pub const MCP_CALL_GRANT: &str = "mcp:call:<server>";
/// The longest server id the family accepts.
pub const MAX_SERVER_ID_LEN: usize = 64;

/// Whether `id` is a server id: `[a-z0-9][a-z0-9_-]*`, at most [`MAX_SERVER_ID_LEN`] characters.
pub fn valid_server_id(id: &str) -> bool {
    let mut bytes = id.bytes();
    id.len() <= MAX_SERVER_ID_LEN
        && matches!(bytes.next(), Some(b) if b.is_ascii_lowercase() || b.is_ascii_digit())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}
/// The server a well-formed `mcp:call:<server-id>` capability names.
pub fn mcp_call_server(capability: &str) -> Option<&str> {
    capability
        .strip_prefix(MCP_CALL_PREFIX)
        .filter(|id| valid_server_id(id))
}
fn is_mcp_call(capability: &str) -> bool {
    capability.starts_with(MCP_CALL_PREFIX)
}

pub fn known(capability: &str) -> bool {
    ALL.contains(&capability) || mcp_call_server(capability).is_some()
}
pub fn full() -> Vec<String> {
    ALL.iter().map(|s| (*s).to_owned()).collect()
}
pub fn scope_allows(scope: &str, capability: &str) -> bool {
    known(capability)
        && (!matches!(scope, "team" | "message") || !TEAM_EXCLUDED.contains(&capability))
        && (scope != "message" || !MESSAGE_EXCLUDED.contains(&capability))
        // Policy: message content never gets `mcp:call:*`. Team content may declare it; the hub
        // then lets it call only the server's `read_tools` (`Caller::Tile::team_page`).
        && (scope != "message" || !is_mcp_call(capability))
}
pub fn slot_allows(slot: &str, capability: &str) -> bool {
    known(capability)
        && (!matches!(slot, "message" | "dock") || !is_mcp_call(capability))
        && (slot != "dock" || scope_allows("team", capability))
        && records_allows(slot, "private", capability)
}

/// Whether a source may hold `capability` of the `mcp:call:*` family. A message never does.
/// Private and team content may declare it (the dock, which follows the active team, may not);
/// the person's per-dashboard override (`overridden`) can name it anywhere but a message.
/// Published (hosted) dashboards get no frame at all, and publishing refuses a page that
/// declares the family.
pub(crate) fn mcp_call_allows(slot: &str, scope: &str, overridden: bool, capability: &str) -> bool {
    mcp_call_server(capability).is_some()
        && slot != "message"
        && scope != "message"
        && if overridden {
            true
        } else {
            slot_allows(slot, capability) && scope_allows(scope, capability)
        }
}

/// The private records pair stays inside private panes under team-safe.
pub(crate) fn records_allows(slot: &str, scope: &str, capability: &str) -> bool {
    !matches!(capability, "records:read:own" | "records:write:own")
        || (!matches!(slot, "centre" | "dock" | "message") && !matches!(scope, "team" | "message"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vocabulary_excludes_reserved_peer_capabilities() {
        assert_eq!(ALL.len(), 31);
        assert!(known("inbox:read:all-teams"));
        assert!(!known("inbox:nuke"));
        assert!(!known("peer:query"));
    }

    #[test]
    fn the_mcp_call_family_is_known_for_a_well_formed_server_id_only() {
        for good in ["mcp:call:codesense", "mcp:call:gmail", "mcp:call:a_b-9"] {
            assert!(known(good), "{good}");
        }
        let long = format!("mcp:call:{}", "a".repeat(MAX_SERVER_ID_LEN + 1));
        for bad in [
            "mcp:call:",
            "mcp:call:*",
            "mcp:call:Gmail",
            "mcp:call:-gmail",
            "mcp:call:gm ail",
            "mcp:call:a:b",
            "mcp:call:a/b",
            "mcp:call:é",
            "mcp:calls:gmail",
            "mcp:call",
            long.as_str(),
        ] {
            assert!(!known(bad), "{bad}");
        }
        assert_eq!(mcp_call_server("mcp:call:gmail"), Some("gmail"));
        assert_eq!(mcp_call_server("sessions:read"), None);
        assert!(!ALL.iter().any(|cap| cap.starts_with(MCP_CALL_PREFIX)));
    }

    #[test]
    fn policy_ceilings_keep_private_and_act_reach_out_of_team_and_message() {
        assert!(!scope_allows("team", "records:read:own"));
        assert!(!scope_allows("team", "terminal:control"));
        assert!(scope_allows("team", "launch"));
        assert!(!scope_allows("message", "launch"));
        assert!(scope_allows("message", "inbox:write"));
        assert!(scope_allows("private", "admin"));
        assert!(!slot_allows("dock", "inbox:read:all-teams"));
        assert!(slot_allows("right-pane", "inbox:read:all-teams"));
    }
}
