// SPDX-License-Identifier: MIT
//! Chat as a role: which role a post speaks as, and the cursor a role reader keeps.
//!
//! A session that holds a role posts as the role, and reads and is told the chat from
//! the role's cursor, so a new holder carries on where the last one stopped. The holds
//! live in the repo's role store; the chat store keeps the ones it has seen so its
//! cursor reads need no store of their own (see [`super::store::WorkspaceChatStore::set_role_holds`]).

use super::model::RoleHolder;

/// A live hold of a role by a session, with what the chat needs of the role's record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleHold {
    /// The repo role id.
    pub role: String,
    /// Grows with each take of the role; a write from an older lease is ignored.
    pub lease: i64,
    /// The role record's scope: `global`, `story:<id>` or `workspace:<id>`.
    pub scope: String,
    /// The role's display name.
    pub name: String,
    pub persona: Option<crate::queue_roles::RolePersona>,
    /// Every session that has held the role, this one included.
    pub former_sessions: Vec<String>,
}

impl RoleHold {
    /// The name a post shows: the role's, then the persona's when it has one.
    pub fn shown_name(&self) -> String {
        match &self.persona {
            Some(p) if !p.name.trim().is_empty() => format!("{} · {}", self.name, p.name.trim()),
            _ => self.name.clone(),
        }
    }

    /// Whether the role is scoped to the chat `workspace` (a story's or a workspace's).
    pub fn scoped_to(&self, workspace: &str) -> bool {
        if self.scope == workspace {
            return true;
        }
        match self.scope.strip_prefix("workspace:") {
            Some(id) => [id.to_string(), format!("ws:{id}"), format!("generic:{id}")]
                .iter()
                .any(|w| w == workspace),
            None => false,
        }
    }

    fn named(&self, wanted: &str) -> bool {
        let wanted = wanted.trim();
        let wanted = wanted.strip_prefix("role:").unwrap_or(wanted);
        self.role.eq_ignore_ascii_case(wanted) || self.name.eq_ignore_ascii_case(wanted)
    }
}

/// The role a post speaks as, as the server decided it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleVoice {
    pub role: String,
    pub holder: RoleHolder,
}

/// The session holds no role by the name an agent passed as `asRole`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotHeld(pub String);

impl std::fmt::Display for NotHeld {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "you do not hold the role `{}`", self.0)
    }
}

/// The role a session's post in chat `workspace` speaks as, of the roles it holds: the
/// one named by `as_role` when it names one, else the one scoped to the workspace or
/// its story, else a global one. `None` when it holds none that fits.
pub fn pick<'a>(
    holds: &'a [RoleHold],
    workspace: &str,
    as_role: Option<&str>,
) -> Result<Option<&'a RoleHold>, NotHeld> {
    if let Some(wanted) = as_role.map(str::trim).filter(|w| !w.is_empty()) {
        return holds
            .iter()
            .find(|h| h.named(wanted))
            .map(Some)
            .ok_or_else(|| NotHeld(wanted.to_string()));
    }
    Ok(holds
        .iter()
        .find(|h| h.scoped_to(workspace))
        .or_else(|| holds.iter().find(|h| h.scope == "global")))
}

/// A session's name when it posts as itself, spelled "name (session)" when a role is
/// called the same, so the two never read as one voice.
pub fn session_label(name: &str, roles: &[(String, String)]) -> String {
    let clash = roles
        .iter()
        .any(|(id, role_name)| id.eq_ignore_ascii_case(name) || role_name.eq_ignore_ascii_case(name));
    if clash {
        format!("{name} (session)")
    } else {
        name.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::queue_roles::RolePersona;

    fn hold(role: &str, scope: &str) -> RoleHold {
        RoleHold {
            role: role.into(),
            lease: 1,
            scope: scope.into(),
            name: role.to_uppercase(),
            persona: None,
            former_sessions: vec![],
        }
    }

    #[test]
    fn the_role_scoped_to_the_chat_wins_over_the_global_one() {
        let holds = [hold("boss", "global"), hold("lead", "story:s1")];
        assert_eq!(pick(&holds, "story:s1", None).unwrap().unwrap().role, "lead");
        assert_eq!(pick(&holds, "story:s2", None).unwrap().unwrap().role, "boss");
        let by_workspace = [hold("boss", "global"), hold("lead", "workspace:w1")];
        assert_eq!(pick(&by_workspace, "ws:w1", None).unwrap().unwrap().role, "lead");
    }

    #[test]
    fn a_session_with_no_fitting_role_speaks_as_itself() {
        let holds = [hold("lead", "story:s1")];
        assert!(pick(&holds, "story:s2", None).unwrap().is_none());
        assert!(pick(&[], "story:s1", None).unwrap().is_none());
    }

    #[test]
    fn as_role_chooses_among_held_roles_and_refuses_one_not_held() {
        let holds = [hold("boss", "global"), hold("lead", "story:s1")];
        let chosen = pick(&holds, "story:s1", Some("role:boss")).unwrap().unwrap();
        assert_eq!(chosen.role, "boss");
        assert_eq!(pick(&holds, "story:s1", Some("BOSS")).unwrap().unwrap().role, "boss");
        assert_eq!(
            pick(&holds, "story:s1", Some("other")),
            Err(NotHeld("other".into()))
        );
    }

    #[test]
    fn a_persona_adds_its_name_to_the_shown_name() {
        let mut h = hold("boss", "global");
        assert_eq!(h.shown_name(), "BOSS");
        h.persona = Some(RolePersona {
            name: "Ada".into(),
            avatar: None,
        });
        assert_eq!(h.shown_name(), "BOSS · Ada");
    }

    #[test]
    fn a_session_named_like_a_role_is_labelled_a_session() {
        let roles = vec![("coordinator".to_string(), "Coordinator".to_string())];
        assert_eq!(session_label("coordinator", &roles), "coordinator (session)");
        assert_eq!(session_label("Coordinator", &roles), "Coordinator (session)");
        assert_eq!(session_label("dev", &roles), "dev");
    }
}
