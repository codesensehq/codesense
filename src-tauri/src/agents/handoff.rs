// SPDX-License-Identifier: MIT
//! The `handoff` block of `agent.yaml`: when an agent's context is refreshed, which extra
//! sections its handoff note carries, and whether it may refresh at all.
//!
//! ```yaml
//! handoff:
//!   at: 50%          # or "task" (only on handoff_start)
//!   carry: []        # extra note sections
//!   enabled: true    # false for one-shot agents
//! ```
//!
//! The block is read from the definition's carried keys, so an older build keeps it
//! through an edit. A value that is not valid is reported by [`check`] and the built-in
//! default applies in its place.

use serde::{Deserialize, Serialize};

use super::model::Agent;

/// The key in `agent.yaml`.
pub const KEY: &str = "handoff";

/// Where in a context's fill a refresh is due.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum At {
    /// Only when the agent itself calls `handoff_start`.
    Task,
    /// At this share of the context window, 10 to 90.
    Percent(u8),
}

/// What a build says about its handoff, with the defaults filled in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Handoff {
    pub at: At,
    pub carry: Vec<String>,
    pub enabled: bool,
}

impl Default for Handoff {
    fn default() -> Self {
        Self {
            at: DEFAULT_AT,
            carry: Vec::new(),
            enabled: true,
        }
    }
}

pub const DEFAULT_AT: At = At::Percent(50);

/// `task`, or a whole percentage from 10% to 90%.
pub fn parse_at(raw: &str) -> Result<At, String> {
    let text = raw.trim();
    if text == "task" {
        return Ok(At::Task);
    }
    let bad = || format!("handoff.at {text:?} must be \"task\" or a percentage from 10% to 90%");
    let digits = text.strip_suffix('%').ok_or_else(bad)?;
    match digits.trim().parse::<u8>() {
        Ok(n) if (10..=90).contains(&n) => Ok(At::Percent(n)),
        _ => Err(bad()),
    }
}

fn block(agent: &Agent) -> Option<&serde_yaml::Mapping> {
    agent.extra.get(KEY)?.as_mapping()
}

fn value<'a>(map: &'a serde_yaml::Mapping, key: &str) -> Option<&'a serde_yaml::Value> {
    map.get(serde_yaml::Value::String(key.into()))
}

/// What is wrong with the agent's `handoff` block, if anything.
pub fn check(agent: &Agent) -> Result<(), String> {
    let Some(raw) = agent.extra.get(KEY) else {
        return Ok(());
    };
    let Some(map) = raw.as_mapping() else {
        return Err("handoff must be a block with at, carry and enabled".into());
    };
    if let Some(at) = value(map, "at") {
        match at {
            serde_yaml::Value::String(s) => {
                parse_at(s)?;
            }
            // `at: 50` without the percent sign is not a percentage.
            other => {
                return Err(format!(
                    "handoff.at {other:?} must be \"task\" or a percentage from 10% to 90%"
                ))
            }
        }
    }
    if let Some(carry) = value(map, "carry") {
        let ok = carry.as_sequence().is_some_and(|items| {
            items
                .iter()
                .all(|i| i.as_str().is_some_and(|s| !s.trim().is_empty()))
        });
        if !ok {
            return Err("handoff.carry must be a list of section names".into());
        }
    }
    if let Some(enabled) = value(map, "enabled") {
        if !enabled.is_bool() {
            return Err("handoff.enabled must be true or false".into());
        }
    }
    Ok(())
}

/// The agent's handoff settings: each valid key as written, the built-in default for
/// an absent or invalid one.
pub fn settings(agent: &Agent) -> Handoff {
    let mut out = Handoff::default();
    let Some(map) = block(agent) else {
        return out;
    };
    if let Some(at) = value(map, "at")
        .and_then(|v| v.as_str())
        .and_then(|s| parse_at(s).ok())
    {
        out.at = at;
    }
    if let Some(items) = value(map, "carry").and_then(|v| v.as_sequence()) {
        let carry: Vec<String> = items
            .iter()
            .filter_map(|i| i.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if carry.len() == items.len() {
            out.carry = carry;
        }
    }
    if let Some(enabled) = value(map, "enabled").and_then(|v| v.as_bool()) {
        out.enabled = enabled;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent_with(yaml: &str) -> Agent {
        let mut agent =
            crate::agents::builtin::definition(codesense_pty_core::agent_cli::AgentCli::ALL[0]);
        let extra: serde_yaml::Mapping = serde_yaml::from_str(yaml).unwrap();
        for (k, v) in extra {
            agent.extra.insert(k.as_str().unwrap().to_string(), v);
        }
        agent
    }

    // invalid handoff settings fall back to defaults
    #[test]
    fn an_agent_without_the_block_gets_the_built_in_defaults() {
        let agent = agent_with("other: 1");
        assert_eq!(check(&agent), Ok(()));
        assert_eq!(
            settings(&agent),
            Handoff {
                at: At::Percent(50),
                carry: vec![],
                enabled: true
            }
        );
    }

    // invalid handoff settings fall back to defaults
    #[test]
    fn task_and_percentages_from_ten_to_ninety_are_valid() {
        for (raw, want) in [
            ("task", At::Task),
            ("10%", At::Percent(10)),
            ("50%", At::Percent(50)),
            ("90%", At::Percent(90)),
        ] {
            let agent = agent_with(&format!(
                "handoff:\n  at: \"{raw}\"\n  carry: [review-diff]\n  enabled: false"
            ));
            assert_eq!(check(&agent), Ok(()), "{raw}");
            let got = settings(&agent);
            assert_eq!(got.at, want);
            assert_eq!(got.carry, vec!["review-diff".to_string()]);
            assert!(!got.enabled);
        }
    }

    // invalid handoff settings fall back to defaults
    #[test]
    fn any_other_at_is_reported_and_the_default_applies() {
        for raw in [
            "\"9%\"", "\"91%\"", "\"0%\"", "\"100%\"", "\"half\"", "\"50\"", "50", "\"-5%\"",
            "\"\"", "true",
        ] {
            let agent = agent_with(&format!("handoff:\n  at: {raw}\n  enabled: false"));
            let error = check(&agent).unwrap_err();
            assert!(error.contains("handoff.at"), "{raw}: {error}");
            let got = settings(&agent);
            assert_eq!(got.at, DEFAULT_AT, "{raw}");
            // The rest of a block with a bad `at` still applies.
            assert!(!got.enabled, "{raw}");
        }
    }

    // invalid handoff settings fall back to defaults
    #[test]
    fn a_save_refuses_a_bad_at_through_validation() {
        let agent = agent_with("handoff:\n  at: 95%");
        let error = agent.validate().unwrap_err();
        assert!(error.to_string().contains("handoff.at"), "{error}");
        assert!(agent_with("handoff:\n  at: 95%").extra.contains_key(KEY));
        assert_eq!(agent_with("handoff:\n  at: task").validate(), Ok(()));
    }

    #[test]
    fn a_bad_carry_or_enabled_is_reported() {
        assert!(check(&agent_with("handoff:\n  carry: nope")).is_err());
        assert!(check(&agent_with("handoff:\n  carry: [\"\"]")).is_err());
        assert!(check(&agent_with("handoff:\n  enabled: maybe")).is_err());
        assert!(check(&agent_with("handoff: 3")).is_err());
        assert!(settings(&agent_with("handoff:\n  carry: nope")).enabled);
    }
}
