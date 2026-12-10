// SPDX-License-Identifier: MIT
//! The structured parts of an `ask_user` question: a one-line summary, options with what each
//! changes and what the agent does next, the agent's recommendation and the evidence it cites.
//! The person's "catch me up" briefing reads them. Every part is optional, and an old-style call
//! (`question` plus string `options`) means exactly what it did before.
//!
//! The UI event keeps `options` as the list of labels, so a surface that knows only labels works
//! unchanged; the detail rides beside it in `optionDetails`, `summary`, `recommendation` and
//! `evidence`.
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Map, Value};

/// The most evidence refs one question may cite.
pub(crate) const EVIDENCE_MAX: usize = 8;
/// The longest summary, recommendation reason, consequence or next step, in characters.
const LINE_MAX: usize = 280;
/// The kinds of thing evidence may point at; each opens as a tile.
const EVIDENCE_KINDS: [&str; 5] = ["file", "tile", "pr", "message", "record"];

/// One choice: a plain label, or a label with what choosing it changes and what happens next.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum AskOption {
    Label(String),
    Detailed {
        label: String,
        /// What choosing it changes.
        #[serde(default)]
        consequence: Option<String>,
        /// What you do next if it is chosen.
        #[serde(default)]
        next: Option<String>,
    },
}

impl AskOption {
    pub(crate) fn label(&self) -> &str {
        match self {
            AskOption::Label(label) | AskOption::Detailed { label, .. } => label,
        }
    }
}

/// Which option you recommend, and why.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct AskRecommendation {
    /// One of the option labels.
    pub option: String,
    pub why: String,
}

/// Something the person can open to check: a file, a tile, a PR, a message or a record.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct AskEvidence {
    /// `file` | `tile` | `pr` | `message` | `record`.
    pub kind: String,
    /// The stable ref: a content path, a tile id, a PR URL, a message id or `<app>/<id>`.
    #[serde(rename = "ref")]
    pub reference: String,
    #[serde(default)]
    pub label: Option<String>,
}

/// One line: whitespace runs folded, at most [`LINE_MAX`] characters; None when empty.
fn line(text: Option<&str>) -> Option<String> {
    let folded = text?.split_whitespace().collect::<Vec<_>>().join(" ");
    if str::is_empty(&folded) {
        return None;
    }
    Some(match folded.char_indices().nth(LINE_MAX) {
        Some((cut, _)) => format!("{}…", &folded[..cut]),
        None => folded,
    })
}

/// Adds the structured parts to the `mcp:ask-user` event `payload`, or says what is wrong with
/// them. `options` (labels only) is set here too.
pub(crate) fn add_structured(
    payload: &mut Value,
    summary: Option<&str>,
    options: Option<&[AskOption]>,
    recommendation: Option<&AskRecommendation>,
    evidence: Option<&[AskEvidence]>,
) -> Result<(), String> {
    let options = options.unwrap_or_default();
    let labels: Vec<&str> = options.iter().map(AskOption::label).collect();
    if labels.iter().any(|l| str::is_empty(str::trim(l))) {
        return Err("every option needs a label".into());
    }
    let obj: &mut Map<String, Value> = payload
        .as_object_mut()
        .ok_or_else(|| "the ask payload is not an object".to_string())?;
    if !<[&str]>::is_empty(&labels) {
        obj.insert("options".into(), json!(labels));
    }
    if options
        .iter()
        .any(|o| matches!(o, AskOption::Detailed { .. }))
    {
        let details: Vec<Value> = options
            .iter()
            .map(|o| match o {
                AskOption::Label(label) => json!({ "label": label }),
                AskOption::Detailed {
                    label,
                    consequence,
                    next,
                } => json!({
                    "label": label,
                    "consequence": line(consequence.as_deref()),
                    "next": line(next.as_deref()),
                }),
            })
            .collect();
        obj.insert("optionDetails".into(), json!(details));
    }
    if let Some(summary) = line(summary) {
        obj.insert("summary".into(), json!(summary));
    }
    if let Some(rec) = recommendation {
        if !labels.contains(&String::as_str(&rec.option)) {
            return Err(format!(
                "recommendation.option \"{}\" is not one of the options",
                rec.option
            ));
        }
        let why = line(Some(&rec.why)).ok_or("recommendation.why must say why")?;
        obj.insert(
            "recommendation".into(),
            json!({ "option": rec.option, "why": why }),
        );
    }
    if let Some(evidence) = evidence.filter(|e| !<[AskEvidence]>::is_empty(e)) {
        if evidence.len() > EVIDENCE_MAX {
            return Err(format!("at most {EVIDENCE_MAX} evidence refs"));
        }
        let mut refs = Vec::with_capacity(evidence.len());
        for e in evidence {
            if !EVIDENCE_KINDS.contains(&String::as_str(&e.kind)) {
                return Err(format!(
                    "evidence kind \"{}\" is not one of {}",
                    e.kind,
                    EVIDENCE_KINDS.join(", ")
                ));
            }
            let reference = e.reference.trim();
            if str::is_empty(reference) {
                return Err("every evidence ref needs a ref".into());
            }
            refs.push(json!({
                "kind": e.kind,
                "ref": reference,
                "label": line(e.label.as_deref()),
            }));
        }
        obj.insert("evidence".into(), json!(refs));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts() -> Vec<AskOption> {
        serde_json::from_value(json!([
            "Keep the draft",
            {"label": "Send it", "consequence": "Dana gets it now", "next": "I file the thread"}
        ]))
        .unwrap()
    }

    #[test]
    fn an_old_style_ask_is_unchanged() {
        let mut payload = json!({"question": "Send?"});
        let options: Vec<AskOption> = serde_json::from_value(json!(["Yes", "No"])).unwrap();
        add_structured(&mut payload, None, Some(&options), None, None).unwrap();
        assert_eq!(
            payload,
            json!({"question": "Send?", "options": ["Yes", "No"]})
        );
    }

    #[test]
    fn detailed_options_keep_labels_and_add_details() {
        let mut payload = json!({"question": "Send?"});
        let rec = AskRecommendation {
            option: "Send it".into(),
            why: "  She asked\n today ".into(),
        };
        let evidence: Vec<AskEvidence> = serde_json::from_value(
            json!([{"kind": "message", "ref": "77", "label": "Dana's ask"}]),
        )
        .unwrap();
        add_structured(
            &mut payload,
            Some("Venue email is ready"),
            Some(&opts()),
            Some(&rec),
            Some(&evidence),
        )
        .unwrap();
        assert_eq!(payload["options"], json!(["Keep the draft", "Send it"]));
        assert_eq!(
            payload["optionDetails"][0],
            json!({"label": "Keep the draft"})
        );
        assert_eq!(payload["optionDetails"][1]["next"], "I file the thread");
        assert_eq!(payload["summary"], "Venue email is ready");
        assert_eq!(
            payload["recommendation"],
            json!({"option": "Send it", "why": "She asked today"})
        );
        assert_eq!(payload["evidence"][0]["ref"], "77");
    }

    #[test]
    fn refuses_what_the_briefing_cannot_show() {
        let base = json!({"question": "q"});
        let bad_rec = AskRecommendation {
            option: "Other".into(),
            why: "x".into(),
        };
        let mut p = base.clone();
        assert!(add_structured(&mut p, None, Some(&opts()), Some(&bad_rec), None).is_err());
        let no_why = AskRecommendation {
            option: "Send it".into(),
            why: "  ".into(),
        };
        let mut p = base.clone();
        assert!(add_structured(&mut p, None, Some(&opts()), Some(&no_why), None).is_err());
        let kind: Vec<AskEvidence> =
            serde_json::from_value(json!([{"kind": "url", "ref": "https://x"}])).unwrap();
        let mut p = base.clone();
        assert!(add_structured(&mut p, None, None, None, Some(&kind)).is_err());
        let many: Vec<AskEvidence> = (0..=EVIDENCE_MAX)
            .map(|i| AskEvidence {
                kind: "file".into(),
                reference: format!("f{i}"),
                label: None,
            })
            .collect();
        let mut p = base;
        assert!(add_structured(&mut p, None, None, None, Some(&many)).is_err());
    }
}
