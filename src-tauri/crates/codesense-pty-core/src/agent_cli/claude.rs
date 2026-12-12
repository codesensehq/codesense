// SPDX-License-Identifier: MIT
//! Claude Code.

use std::sync::LazyLock;

use serde::Deserialize;

use super::hooks::{self, HookInput};
use super::permission::{self, PermissionAsk};
use super::*;

pub(super) struct Claude;

static DESCRIPTOR: LazyLock<Descriptor> = LazyLock::new(|| Descriptor {
    name: "Claude Code".into(),
    binary: "claude".into(),
    // The oldest CLI whose flags this recipe relies on; the dependency check refuses older.
    min_version: (2, 0),
    machine_check: None,
    // A subscription session must never bill an inherited API key.
    env_suppress: strings(&["ANTHROPIC_API_KEY"]),
    // The CLI ranks these above the login in its config folder.
    account_env_scrub: strings(&[
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "CLAUDE_CODE_USE_FOUNDRY",
        "ANTHROPIC_PROFILE",
    ]),
    root_doc: "CLAUDE.md".into(),
    shadowing_root_docs: Vec::new(),
    shadowing_root_docs_up_to_git_root: false,
    headless_entry: strings(&["-p"]),
    // The status hooks in the per-launch settings file post `PermissionRequest`.
    attention: Some(AttentionSignal::Hooks),
    mcp_scope: Some(McpScope {
        config_filename: ".mcp.json".into(),
        server_map_key: "mcpServers".into(),
        bridge_id: "codesense".into(),
        bridge_entry: McpBridgeEntry::Command,
        format: ConfigFragmentFormat::Json,
        injection: ScopeInjection::ConfigFlag {
            flag_template: strings(&["--mcp-config", "{path}", "--strict-mcp-config"]),
            open_flag_template: Some(strings(&["--mcp-config", "{path}"])),
            settings_flag_template: Some(strings(&["--settings", "{path}"])),
        },
        bridge_override: None,
        inventory: None,
    }),
    add_dir_flag: Some("--add-dir".into()),
    prompt_operand: true,
    prompt_flag: None,
    initial_prompt_limit: None,
    headless_aliases: strings(&["--print"]),
    bypass_flag: "--dangerously-skip-permissions".into(),
    home_env: "CLAUDE_CONFIG_DIR".into(),
    home_default: Some("~/.claude".into()),
    launch_settings: LaunchSettings::Flag("--settings".into()),
    // `--setting-sources` and `--strict-mcp-config` are its own isolation switches:
    // CodeSense's scope is still passed explicitly, so a saved Agent may pass them.
    startup: StartupRules {
        name: "Claude",
        refused: &[],
        settings_keys: &["permissions", "hooks"],
        string_settings: false,
    },
    default_context: strings(&[
        "CLAUDE.md",
        ".claude/commands",
        ".claude/hooks",
        ".claude/agents",
        ".claude/skills",
    ]),
    skills_dir: ".claude/skills/".into(),
    commands_dir: Some(".claude/commands/".into()),
    telemetry: Some(TelemetryExport {
        env: vec![
            ("CLAUDE_CODE_ENABLE_TELEMETRY".into(), "1".into()),
            ("OTEL_LOGS_EXPORTER".into(), "otlp".into()),
            ("OTEL_METRICS_EXPORTER".into(), "none".into()),
            ("OTEL_EXPORTER_OTLP_PROTOCOL".into(), "http/json".into()),
            ("OTEL_EXPORTER_OTLP_ENDPOINT".into(), "{endpoint}".into()),
        ],
        argv: Vec::new(),
        default_overrides: Vec::new(),
        // One `api_request` per model call, with its own request id and reported cost.
        usage_event_name: "api_request".into(),
        usage_event_kind: None,
        usage_attributes: strings(&[
            "event.name",
            "event.timestamp",
            "request_id",
            "session.id",
            "model",
            "input_tokens",
            "output_tokens",
            "cache_read_tokens",
            "cache_creation_tokens",
            "cache_creation_5m_tokens",
            "cache_creation_1h_tokens",
            "cost_usd",
        ]),
    }),
    usage_snapshot_timing: false,
    attribution_hook_trust: false,
    conversation: Some(Conversation {
        id_argv: Some(strings(&["--session-id", "{session_id}"])),
        resume_argv: strings(&["--resume", "{session_id}"]),
        id_shape: IdShape::Uuid,
    }),
    project_hooks: Some(ProjectHooks {
        committed: ".claude/settings.json".into(),
        local: ".claude/settings.local.json".into(),
        status_verb: codesense_host_proto::hook::Verb::Notify,
        reply_verb: Some(codesense_host_proto::hook::Verb::ReplyCheck),
    }),
    // The oldest release remote tasks were qualified on, with every flag the task
    // harness passes.
    release: Release {
        prefix: "",
        suffix: " (Claude Code)",
        min: (2, 1, 141),
        before_major: None,
        before: None,
        first_line: false,
        supported: "Claude Code 2.1.141 or newer",
        // Windows hooks set `onFailure`, which Claude reads from this release on.
        windows_min: Some((2, 1, 295)),
        windows_supported: Some("Claude Code 2.1.295 or newer"),
    },
});

static PROBE: Probe = Probe {
    cache_version: false,
    version_env: &[],
    version_budget: super::DEFAULT_VERSION_BUDGET,
    launch_flags: &["--mcp-config", "--strict-mcp-config"],
    agent_flags: &["--settings"],
    activity: ActivityProbe::HelpFlag("--settings"),
    help_subcommand: &[],
};

static TRANSCRIPT: LazyLock<StructuredTranscriptCapability> =
    LazyLock::new(|| StructuredTranscriptCapability {
        headless: Some(HeadlessStructured {
            request_argv: strings(&["--output-format", "stream-json", "--verbose"]),
            format: TranscriptFormat::AnthropicStreamJson,
            argv_prompt_flag: None,
        }),
        interactive: Some(InteractiveStructured {
            session_log_glob: "~/.claude/projects/{enc_cwd}/{session_id}.jsonl".into(),
            format: TranscriptFormat::AnthropicSessionJsonl,
        }),
    });

/// The session log of the Claude session `id` under its home `home`: the one
/// `projects/<encoded cwd>/<id>.jsonl`, found by the id alone so a relocated home or a cwd
/// spelling never matters. `None` unless exactly one regular file (not a link) under `home` is it.
fn session_log(home: &std::path::Path, id: &str) -> Option<std::path::PathBuf> {
    use std::fs;
    uuid::Uuid::parse_str(id)
        .ok()
        .filter(|u| u.to_string() == id)?;
    if !home.is_absolute() {
        return None;
    }
    let projects = home.join("projects");
    if !fs::symlink_metadata(&projects).ok()?.is_dir() {
        return None;
    }
    let root = projects.canonicalize().ok()?;
    let name = format!("{id}.jsonl");
    let mut found = None;
    for entry in fs::read_dir(&root).ok()? {
        let dir = entry.ok()?;
        if !dir.file_type().ok()?.is_dir() {
            continue;
        }
        let candidate = dir.path().join(&name);
        if fs::symlink_metadata(&candidate).is_ok_and(|m| m.is_file()) {
            if found.replace(candidate).is_some() {
                return None;
            }
        }
    }
    let canon = found?.canonicalize().ok()?;
    canon.starts_with(&root).then_some(canon)
}

/// Every hook the activity observer folds.
const OBSERVER_EVENTS: &[&str] = &[
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Notification",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "Stop",
    "StopFailure",
    "SessionEnd",
];

/// The hooks its status hook runs at: exactly what the status receiver maps.
const STATUS_HOOKS: &[StatusHook] = &[
    StatusHook {
        event: "Stop",
        reports: Event::Stopped,
    },
    StatusHook {
        event: "StopFailure",
        reports: Event::Failed,
    },
    StatusHook {
        event: "PermissionRequest",
        reports: Event::Waiting,
    },
    StatusHook {
        event: "UserPromptSubmit",
        reports: Event::Submitted,
    },
    StatusHook {
        event: "PreToolUse",
        reports: Event::ToolStarted,
    },
    StatusHook {
        event: "PostToolUse",
        reports: Event::ToolFinished,
    },
    StatusHook {
        event: "PostToolUseFailure",
        reports: Event::ToolFinished,
    },
    StatusHook {
        event: "SessionEnd",
        reports: Event::Ended,
    },
];

/// Appends one stable, synchronous observer to a generated settings object, after the
/// user's own handlers; composing again changes nothing.
fn compose_observer(settings: &mut serde_json::Value, helper: &str) -> Result<(), &'static str> {
    let command = hooks::observer_command(AgentCli::Claude, helper);
    hooks::append_settings_hooks(
        settings,
        OBSERVER_EVENTS,
        |_| serde_json::json!({"hooks": [{"type": "command", "command": command, "timeout": 1}]}),
    )
}

/// The subagents a main `Stop`'s `background_tasks` lists as not yet ended, by the
/// `agent_id` their hooks carry (its background shells are not subagents). None when it
/// lists no tasks, or one it can't name, or more than a report holds: the count is then
/// left alone rather than cut.
fn running_subagents(hook: &HookInput) -> Option<Vec<String>> {
    let ids = hook
        .value("background_tasks")?
        .as_array()?
        .iter()
        .filter(|task| {
            task["type"] == "subagent"
                && !matches!(
                    task["status"].as_str(),
                    Some("completed" | "failed" | "killed")
                )
        })
        .map(|task| {
            task["id"]
                .as_str()
                .filter(|id| crate::activity::opaque(id))
                .map(str::to_owned)
        })
        .collect::<Option<Vec<String>>>()?;
    (ids.len() <= crate::activity::MAX_SUBAGENTS).then_some(ids)
}

/// The status line input's allowance windows (Pro and Max plans).
fn status_line_usage(bytes: &[u8]) -> Result<Option<Vec<UsageWindow>>, String> {
    #[derive(Deserialize)]
    struct StatusInput {
        #[serde(default)]
        rate_limits: Option<RateLimits>,
    }
    #[derive(Deserialize)]
    struct RateLimits {
        #[serde(default)]
        five_hour: Option<Window>,
        #[serde(default)]
        seven_day: Option<Window>,
    }
    #[derive(Deserialize)]
    struct Window {
        used_percentage: f64,
        #[serde(default)]
        resets_at: Option<i64>,
    }
    let input: StatusInput = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    let Some(rate_limits) = input.rate_limits else {
        return Ok(None);
    };
    let windows = [
        ("five_hour", "5 hour", rate_limits.five_hour),
        ("seven_day", "7 day", rate_limits.seven_day),
    ]
    .into_iter()
    .filter_map(|(id, label, window)| {
        window.map(|window| UsageWindow {
            id: id.into(),
            label: label.into(),
            used_percent: Some(window.used_percentage),
            resets_at: window.resets_at,
        })
    })
    .collect();
    Ok(Some(windows))
}

impl AgentCliAdapter for Claude {
    fn descriptor(&self) -> &'static Descriptor {
        &DESCRIPTOR
    }

    fn probe(&self) -> &'static Probe {
        &PROBE
    }

    /// Its permission rules deny each left-out bridge tool; it has no enabled-tool list.
    fn denies_unlisted_bridge_tools(&self) -> bool {
        true
    }

    /// The observer and the inbox waiter ride the launch's settings, after the user's
    /// own handlers.
    fn prepare(&self, launch: &mut Prepare<'_>) -> Result<(), &'static str> {
        compose_observer(&mut launch.settings, launch.helper)?;
        self.inbox_hooks(launch)
    }

    /// Its npm install runs this script under `node`.
    fn npm_entry(&self) -> Option<&'static str> {
        Some("node_modules/@anthropic-ai/claude-code/cli.js")
    }

    /// It is reached through its terminal and its waiter.
    fn channel(&self, _: &[String]) -> Option<NativeChannel> {
        None
    }

    fn inbox(&self) -> InboxDelivery {
        InboxDelivery::Waiter {
            events: WAITER_EVENTS,
            replace_events: WAITER_REPLACE_EVENTS,
            hand_over: HandOver::Rewake,
        }
    }

    /// The waiter rides the launch's settings as one `asyncRewake` hook per event; a
    /// settings object that already arms it is left as it is.
    fn inbox_hooks(&self, launch: &mut Prepare<'_>) -> Result<(), &'static str> {
        hooks::append_settings_hooks(&mut launch.settings, &["UserPromptSubmit"], |event| {
            serde_json::json!({"matcher": "", "hooks": [{
                "type": "command", "command": inbox_hook_command(AgentCli::Claude, event), "timeout": 5,
            }]})
        })?;
        hooks::append_settings_hooks(&mut launch.settings, WAITER_EVENTS, |event| {
            serde_json::json!({"matcher": "", "hooks": [{
                "type": "command",
                "command": inbox_hook_command(AgentCli::Claude, event),
                "asyncRewake": true,
                "timeout": INBOX_WAIT_TIMEOUT_SECS,
            }]})
        })
    }

    fn confirms_notice(&self, event: &str) -> bool {
        event == "UserPromptSubmit"
    }

    /// Normal delivery uses its waiter; recovery uses the guarded terminal path.
    fn submit_notice(&self, _: &mut dyn Channel, _: &Notice<'_>) -> SubmitOutcome {
        SubmitOutcome::RefusedNoEffect
    }

    /// Every hook that is not a subagent's names its main turn; its own events report its
    /// prompts and compaction, and its main `Stop` the subagents still running.
    fn normalize(&self, input: &[u8], _qualified: bool) -> Option<Report> {
        let hook = HookInput::parse(input)?;
        let event = match hook.shared_event() {
            Some(event) => event,
            None => match hook.name() {
                "Notification" => match hook.field("notification_type")? {
                    "permission_prompt" => (Event::Waiting, None),
                    "elicitation_dialog" | "elicitation_url_dialog" => {
                        (Event::Waiting, Some("question".to_owned()))
                    }
                    "idle_prompt" => (Event::Prompting, None),
                    _ => return None,
                },
                "PreCompact" => (Event::Compacting, None),
                _ => return None,
            },
        };
        let mut report = hook.report(AgentCli::Claude, event, true)?;
        if report.event == Event::Stopped && report.scope == crate::activity::Scope::Main {
            report.subagents = running_subagents(&hook);
        }
        Some(report)
    }

    /// `/clear` starts a new main session inside the same process.
    fn session_policy(&self) -> SessionPolicy {
        SessionPolicy {
            bind_on_submit: false,
            rebind_on_start: true,
            rebind_to_retired: false,
            observed_from_start: true,
            subagents: Subagents::Reported,
        }
    }

    fn status_hooks(&self) -> &'static [StatusHook] {
        STATUS_HOOKS
    }

    /// One still starting can swallow a paste's end, after which every Enter is a
    /// newline, so it is typed into only once bracketed paste is on.
    fn control(&self) -> Control {
        Control {
            native_readiness: false,
            unready_bound_ms: None,
            exit_line: "/exit",
            bracketed_paste: true,
            submit_starts_turn: true,
            command_prefix: Some('/'),
            channel: None,
        }
    }

    fn output(&self) -> Output {
        Output {
            session_log: Some(session_log),
            session_record: None,
            transcript: Some(&TRANSCRIPT),
            usage: Usage::StatusLine {
                source: "claude_status_line",
                parse: status_line_usage,
            },
        }
    }

    fn restore_tags(&self) -> RestoreTags {
        RestoreTags {
            permission_mode: true,
        }
    }
}

/// What Claude Code's `PermissionRequest` hook carries that its ask is made from. The route
/// reads these off the main agent's hook; a subagent's own hook never reaches it.
#[derive(Debug, Clone, Copy, Default)]
pub struct PermissionHook<'a> {
    pub tool_name: Option<&'a str>,
    pub tool_input: Option<&'a serde_json::Value>,
    pub permission_suggestions: Option<&'a serde_json::Value>,
    /// The folder the CLI runs in, which its file prompts name a file from.
    pub cwd: Option<&'a str>,
}

/// Claude Code's permission ask from its `PermissionRequest` hook: the tool, a bounded preview
/// (the command of a shell call, the path and diff lines of a file change) and its prompt's
/// choices. `matches_in` counts a `replace_all` edit's matches in its file, `None` when the file
/// can't be read.
///
/// The choices mirror the prompt captured in `permission-menu.json`: a digit picks its option
/// at once, so `1` allows this call; `2` is the option the hook's `permission_suggestions` add,
/// offered only when [`suggested_choice`] can name what it grants; a reject is Esc, the prompt's
/// own cancel, since its digit moves when the account adds an option before it. With no tool
/// named, the menu can't be derived and there are no choices.
pub fn permission_ask(
    hook: PermissionHook<'_>,
    at_ms: u64,
    matches_in: impl FnOnce(&str, &str) -> Option<usize>,
) -> PermissionAsk {
    use permission::{line_diff, AskChoice, AskPreview, PreviewKind};
    use serde_json::Value;
    use std::borrow::Cow;
    let tool = hook.tool_name.unwrap_or_default();
    let input = hook.tool_input;
    let text = |key: &str| input.and_then(|i| i.get(key)).and_then(Value::as_str);
    let preview = match tool {
        "Bash" => text("command").map(|c| AskPreview::bounded(PreviewKind::Command, c, None)),
        "Edit" => text("file_path").map(|path| {
            let old = text("old_string").unwrap_or("");
            let diff = line_diff(old, text("new_string").unwrap_or(""));
            let mut preview = AskPreview::bounded(PreviewKind::Diff, &diff, Some(path.to_owned()));
            if input.and_then(|i| i.get("replace_all")).and_then(Value::as_bool) == Some(true) {
                preview.replace_all = true;
                preview.matches = if old.is_empty() { None } else { matches_in(path, old) };
            }
            preview
        }),
        "MultiEdit" => text("file_path").map(|path| {
            let edits = input.and_then(|i| i.get("edits")).and_then(Value::as_array);
            let edits = edits.map_or(&[][..], Vec::as_slice);
            let diff = edits
                .iter()
                .map(|e| {
                    let s = |k: &str| e.get(k).and_then(Value::as_str).unwrap_or("");
                    line_diff(s("old_string"), s("new_string"))
                })
                .collect::<Vec<_>>()
                .join("\n");
            let mut preview = AskPreview::bounded(PreviewKind::Diff, &diff, Some(path.to_owned()));
            preview.replace_all = edits
                .iter()
                .any(|e| e.get("replace_all").and_then(Value::as_bool) == Some(true));
            preview
        }),
        "Write" => text("file_path").map(|path| {
            let diff = line_diff("", text("content").unwrap_or(""));
            let mut preview = AskPreview::bounded(PreviewKind::Diff, &diff, Some(path.to_owned()));
            preview.whole_file = true;
            preview
        }),
        _ => None,
    }
    .unwrap_or_else(AskPreview::none);
    let menu_known = MENU_CAPTURED.contains(&tool);
    let choices = if tool.is_empty() {
        Vec::new()
    } else {
        let once = AskChoice {
            id: "allow-once",
            label: Cow::Borrowed("Allow once"),
            keys: "1",
            once: menu_known,
            rejects: false,
        };
        let mut choices = vec![once];
        choices.extend(suggested_choice(hook.permission_suggestions));
        let deny = Cow::Borrowed("No, tell it what to do");
        choices.push(AskChoice {
            id: "deny",
            label: deny,
            keys: "\u{1b}",
            once: true,
            rejects: true,
        });
        choices
    };
    PermissionAsk {
        runtime: AgentCli::Claude.to_string(),
        tool: tool.to_owned(),
        preview,
        choices,
        at_ms,
        menu_known,
        cwd: hook.cwd.map(str::to_owned),
    }
}

/// The tools whose prompt `permission-menu.json` captured, so `1` is known to allow this call
/// alone. Another tool's first option may do more (the plan prompt's switches the mode).
const MENU_CAPTURED: [&str; 2] = ["Bash", "Edit"];

/// The prompt's second option, named for what its `permission_suggestions` grant, or `None`
/// when they grant nothing or anything [`suggestion_grant`] can't name faithfully: then the ask
/// is answered with that option only in its CLI.
fn suggested_choice(suggestions: Option<&serde_json::Value>) -> Option<permission::AskChoice> {
    let mut granted: Vec<String> = Vec::new();
    let mut accept_edits = false;
    for suggestion in suggestions?.as_array()? {
        match suggestion_grant(suggestion)? {
            Grant::Project(parts) => {
                for part in parts {
                    if !granted.contains(&part) {
                        granted.push(part);
                    }
                }
            }
            Grant::AcceptEdits => accept_edits = true,
        }
    }
    let label = match (accept_edits, granted.is_empty()) {
        (true, true) => String::from("Allow edits for this session (accept edits)"),
        (false, false) => format!("Always allow {} in this project", granted.join(", ")),
        _ => return None,
    };
    if label.len() > SUGGESTED_LABEL_MAX {
        return None;
    }
    Some(permission::AskChoice {
        id: "allow-suggested",
        label: label.into(),
        keys: "2",
        once: false,
        rejects: false,
    })
}

/// The longest second option the card names; a longer one is left to the CLI.
const SUGGESTED_LABEL_MAX: usize = 200;

/// What one suggestion grants: rules or directories that hold in this project from now on, or
/// accept-edits mode for this session.
enum Grant {
    Project(Vec<String>),
    AcceptEdits,
}

/// What one suggestion grants, in words that say how far and how long, or `None` for one the
/// words would misstate. Allow rules and directories saved to the project's settings (shared or
/// local) hold in this project, each named as it is saved; accept-edits mode holds for this
/// session. A grant to the session alone of rules or directories is not named: the captured
/// prompt shows such an option as one for the project (`permission-menu.json`).
fn suggestion_grant(suggestion: &serde_json::Value) -> Option<Grant> {
    use serde_json::Value;
    let field = |key: &str| suggestion.get(key).and_then(Value::as_str);
    let list = |key: &str| suggestion.get(key).and_then(Value::as_array).filter(|l| !l.is_empty());
    match (field("type")?, field("destination")?) {
        ("addRules", "projectSettings" | "localSettings") if field("behavior") == Some("allow") => {
            let rules = list("rules")?.iter().map(rule_name);
            rules.collect::<Option<Vec<_>>>().map(Grant::Project)
        }
        ("addDirectories", "projectSettings" | "localSettings") => {
            let dirs = list("directories")?.iter();
            let dirs = dirs.map(|d| shown(d.as_str()?).map(|d| format!("access to {d}")));
            dirs.collect::<Option<Vec<_>>>().map(Grant::Project)
        }
        ("setMode", "session") if field("mode") == Some("acceptEdits") => Some(Grant::AcceptEdits),
        _ => None,
    }
}

/// A rule as Claude Code saves it: its tool, and in parentheses what of the tool it allows; a
/// rule with no content allows every call of its tool.
fn rule_name(rule: &serde_json::Value) -> Option<String> {
    let tool = shown(rule.get("toolName")?.as_str()?)?;
    match rule.get("ruleContent").and_then(serde_json::Value::as_str) {
        Some(content) => Some(format!("{tool}({})", shown(content)?)),
        None => Some(format!("any {tool} call")),
    }
}

/// `text` when a button can show it as it is: non-empty printable ASCII, so no character in it
/// can read as another or hide.
fn shown(text: &str) -> Option<&str> {
    let printable = text.bytes().all(|b| b.is_ascii_graphic() || b == b' ');
    (printable && !text.is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::activity::Scope;

    const PERMISSION_BASH: &str =
        include_str!("../../../../src/http/routes/fixtures/claude-hooks/PermissionRequest.json");
    const PERMISSION_EDIT: &str =
        include_str!("../../../../src/http/routes/fixtures/claude-hooks/PermissionRequest-Edit.json");
    const PERMISSION_RULES: &str =
        include_str!("../../../../src/http/routes/fixtures/claude-hooks/PermissionRequest-Rules.json");
    const PERMISSION_MENU: &str =
        include_str!("../../../../src/http/routes/fixtures/claude-hooks/permission-menu.json");

    /// The ask a hook makes, read as the route reads it; a `replace_all` file holds 3 matches.
    fn ask_of_hook(hook: &serde_json::Value) -> PermissionAsk {
        let hook = PermissionHook {
            tool_name: hook.get("tool_name").and_then(serde_json::Value::as_str),
            tool_input: hook.get("tool_input"),
            permission_suggestions: hook.get("permission_suggestions"),
            cwd: hook.get("cwd").and_then(serde_json::Value::as_str),
        };
        permission_ask(hook, 7, |_, _| Some(3))
    }

    fn ask_of(raw: &str) -> PermissionAsk {
        ask_of_hook(&serde_json::from_str(raw).unwrap())
    }

    fn choices_of(ask: &PermissionAsk) -> Vec<(&str, &str, &str)> {
        ask.choices.iter().map(|c| (c.id, c.label.as_ref(), c.keys)).collect()
    }

    /// The captured Bash ask suggests a directory and accept-edits mode for the session, but its
    /// prompt's second option reads "always allow access to … from this project": the words
    /// can't name it faithfully, so it is left to the CLI.
    #[test]
    fn a_bash_ask_carries_its_command_and_names_no_option_it_cant() {
        let ask = ask_of(PERMISSION_BASH);
        assert_eq!((ask.runtime.as_str(), ask.tool.as_str(), ask.at_ms), ("claude", "Bash", 7));
        assert_eq!(ask.preview.kind, permission::PreviewKind::Command);
        assert_eq!(ask.preview.text, "touch created.txt");
        assert_eq!(ask.preview.path, None);
        assert_eq!(
            choices_of(&ask),
            [("allow-once", "Allow once", "1"), ("deny", "No, tell it what to do", "\u{1b}")]
        );
    }

    /// The captured Edit ask's second option switches the session to accept edits.
    #[test]
    fn an_edit_ask_names_its_accept_edits_option() {
        let ask = ask_of(PERMISSION_EDIT);
        assert_eq!(ask.preview.kind, permission::PreviewKind::Diff);
        assert_eq!(ask.preview.path.as_deref(), Some("/tmp/claude-hook-capture/notes.txt"));
        assert_eq!(ask.preview.text, "-hello\n+goodbye");
        assert_eq!(ask.preview.lines, 2);
        assert!(!ask.preview.replace_all && ask.preview.matches.is_none());
        assert_eq!(
            choices_of(&ask),
            [
                ("allow-once", "Allow once", "1"),
                ("allow-suggested", "Allow edits for this session (accept edits)", "2"),
                ("deny", "No, tell it what to do", "\u{1b}"),
            ]
        );
    }

    /// Allow once and deny answer this ask alone; the option the suggestions add saves a rule
    /// or a mode for later asks, so it is not once.
    #[test]
    fn only_the_suggested_option_outlives_its_ask() {
        for raw in [PERMISSION_BASH, PERMISSION_EDIT, PERMISSION_RULES] {
            let ask = ask_of(raw);
            for choice in &ask.choices {
                assert_eq!(choice.once, choice.id != "allow-suggested", "{}", choice.id);
            }
        }
    }

    /// Only a captured menu's first option is known to allow the call alone: another tool's
    /// (an MCP tool, or the plan prompt, whose first option switches the mode) is not once, and
    /// its reject is. Only the reject turns the call down.
    #[test]
    fn allow_once_is_once_only_for_a_captured_menu() {
        for raw in [PERMISSION_BASH, PERMISSION_EDIT] {
            assert!(ask_of(raw).menu_known);
        }
        for tool in ["ExitPlanMode", "mcp__acme__delete", "WebFetch"] {
            let ask = ask_of_hook(&serde_json::json!({
                "tool_name": tool,
                "tool_input": { "plan": "1. do it" },
            }));
            assert!(!ask.menu_known, "{tool}");
            let once: Vec<(&str, bool, bool)> =
                ask.choices.iter().map(|c| (c.id, c.once, c.rejects)).collect();
            assert_eq!(once, [("allow-once", false, false), ("deny", true, true)], "{tool}");
        }
    }

    /// An allow rule saved to the project's local settings holds in this project from now on,
    /// and the choice names the rule.
    #[test]
    fn a_rule_for_local_settings_is_always_allow_in_this_project() {
        let ask = ask_of(PERMISSION_RULES);
        assert_eq!(ask.preview.text, "npm test");
        let named = ("allow-suggested", "Always allow Bash(npm test:*) in this project", "2");
        assert_eq!(choices_of(&ask)[1], named);
    }

    /// Each suggestion named or not, with the rules and directories it saves; a mix of a
    /// project grant and a session mode is not named.
    #[test]
    fn the_second_option_is_named_only_when_every_suggestion_is() {
        let label = |suggestions: serde_json::Value| {
            let mut hook: serde_json::Value = serde_json::from_str(PERMISSION_BASH).unwrap();
            hook["permission_suggestions"] = suggestions;
            let ask = ask_of_hook(&hook);
            ask.choices.iter().find(|c| c.keys == "2").map(|c| c.label.to_string())
        };
        let named = |text: &str| Some(text.to_owned());
        let rules = |behavior: &str, destination: &str, rules: serde_json::Value| {
            serde_json::json!({"type": "addRules", "behavior": behavior, "destination": destination,
                "rules": rules})
        };
        let ls = serde_json::json!([{"toolName": "Bash", "ruleContent": "ls:*"}]);
        let rule = |behavior: &str, destination: &str| rules(behavior, destination, ls.clone());
        let ls_here = named("Always allow Bash(ls:*) in this project");
        assert_eq!(label(serde_json::json!([rule("allow", "projectSettings")])), ls_here);
        assert_eq!(label(serde_json::json!([rule("allow", "localSettings")])), ls_here);
        assert_eq!(label(serde_json::json!([rule("allow", "userSettings")])), None, "every project");
        assert_eq!(label(serde_json::json!([rule("allow", "session")])), None, "session rules");
        assert_eq!(label(serde_json::json!([rule("deny", "localSettings")])), None, "not an allow");
        let local = |list: serde_json::Value| {
            label(serde_json::json!([rules("allow", "localSettings", list)]))
        };
        assert_eq!(
            local(serde_json::json!([{"toolName": "Bash"}])),
            named("Always allow any Bash call in this project"),
            "a whole tool reads apart from a narrow rule"
        );
        assert_eq!(
            local(serde_json::json!([{"toolName": "Bash", "ruleContent": "ls:*"},
                {"toolName": "Read", "ruleContent": "//w/**"}])),
            named("Always allow Bash(ls:*), Read(//w/**) in this project")
        );
        assert_eq!(local(serde_json::json!([])), None, "no rules");
        assert_eq!(local(serde_json::json!([{"ruleContent": "ls:*"}])), None, "no tool");
        let content = |content: &str| {
            local(serde_json::json!([{"toolName": "Bash", "ruleContent": content}]))
        };
        assert_eq!(content(""), None, "empty content");
        assert_eq!(content("rm \u{202e}x"), None, "a character a button could misread");
        assert_eq!(content("caf\u{e9}"), None, "not ASCII");
        assert_eq!(content(&"x".repeat(SUGGESTED_LABEL_MAX)), None, "too long to show");
        let dirs = serde_json::json!({"type": "addDirectories", "destination": "localSettings",
            "directories": ["/w"]});
        let w_here = named("Always allow access to /w in this project");
        assert_eq!(label(serde_json::json!([dirs.clone()])), w_here);
        let accept = serde_json::json!({"type": "setMode", "destination": "session",
            "mode": "acceptEdits"});
        assert_eq!(
            label(serde_json::json!([accept.clone()])),
            named("Allow edits for this session (accept edits)")
        );
        let bypass = serde_json::json!({"type": "setMode", "destination": "session",
            "mode": "bypassPermissions"});
        assert_eq!(label(serde_json::json!([bypass])), None, "another mode");
        let both = [dirs.clone(), rule("allow", "projectSettings"), dirs.clone()];
        let both_here = named("Always allow access to /w, Bash(ls:*) in this project");
        assert_eq!(label(serde_json::json!(both)), both_here, "each grant named once");
        assert_eq!(label(serde_json::json!([dirs, accept])), None, "two grants in one option");
        assert_eq!(label(serde_json::json!([])), None, "nothing suggested");
        assert_eq!(label(serde_json::Value::Null), None, "no suggestions");
    }

    /// Each choice's keys are the captured prompt's answer for it.
    #[test]
    fn every_choice_types_the_captured_prompts_key() {
        let menu: serde_json::Value = serde_json::from_str(PERMISSION_MENU).unwrap();
        let answers = menu["answers"].as_array().unwrap();
        for raw in [PERMISSION_BASH, PERMISSION_EDIT, PERMISSION_RULES] {
            for choice in ask_of(raw).choices {
                let captured = answers.iter().find(|a| a["id"] == choice.id).expect(choice.id);
                assert_eq!(captured["keys"], choice.keys, "{}", choice.id);
            }
        }
    }

    #[test]
    fn an_ask_without_a_payload_has_no_preview_and_no_choices() {
        let ask = permission_ask(PermissionHook::default(), 0, |_, _| None);
        assert_eq!(ask.preview, permission::AskPreview::none());
        assert!(ask.choices.is_empty());
        let other = ask_of_hook(&serde_json::json!({"tool_name": "WebFetch",
            "tool_input": {"url": "https://example.com"}}));
        assert_eq!(other.preview.kind, permission::PreviewKind::None);
    }

    /// A Write is marked as writing the whole file, since its diff of `+` lines can replace a
    /// file that exists.
    #[test]
    fn a_write_or_multi_edit_ask_is_a_diff() {
        let write = ask_of_hook(&serde_json::json!({"tool_name": "Write",
            "tool_input": {"file_path": "/w/a.txt", "content": "one\ntwo"}}));
        assert_eq!(write.preview.text, "+one\n+two");
        assert!(write.preview.whole_file);
        let multi = ask_of_hook(&serde_json::json!({"tool_name": "MultiEdit",
            "tool_input": {"file_path": "/w/a.txt", "edits": [
                {"old_string": "a", "new_string": "b"},
                {"old_string": "c", "new_string": "d", "replace_all": true}]}}));
        assert_eq!(multi.preview.text, "-a\n+b\n-c\n+d");
        assert!(!multi.preview.whole_file && multi.preview.replace_all);
        assert_eq!(multi.preview.matches, None, "matches are counted for one edit only");
    }

    /// A `replace_all` edit says so, with how many matches its file holds; one whose file
    /// can't be read says so without a count.
    #[test]
    fn a_replace_all_edit_carries_its_match_count() {
        let mut hook: serde_json::Value = serde_json::from_str(PERMISSION_EDIT).unwrap();
        hook["tool_input"]["replace_all"] = serde_json::json!(true);
        let ask = ask_of_hook(&hook);
        assert!(ask.preview.replace_all);
        assert_eq!(ask.preview.matches, Some(3));
        let mut asked = None;
        let unread = permission_ask(
            PermissionHook {
                tool_name: Some("Edit"),
                tool_input: hook.get("tool_input"),
                permission_suggestions: None,
                cwd: None,
            },
            0,
            |path, old| {
                asked = Some((path.to_owned(), old.to_owned()));
                None
            },
        );
        assert!(unread.preview.replace_all && unread.preview.matches.is_none());
        assert_eq!(
            asked,
            Some(("/tmp/claude-hook-capture/notes.txt".to_owned(), "hello".to_owned()))
        );
    }

    #[test]
    fn the_observer_listens_on_every_folded_hook() {
        let mut settings = serde_json::json!({});
        compose_observer(&mut settings, "/app/helper").unwrap();
        for event in OBSERVER_EVENTS {
            assert_eq!(
                settings["hooks"][event][0]["hooks"][0]["command"],
                "'/app/helper' --activity-hook claude",
                "{event}"
            );
        }
        for event in [
            "Notification",
            "SubagentStart",
            "SubagentStop",
            "PreCompact",
            "StopFailure",
        ] {
            assert!(OBSERVER_EVENTS.contains(&event));
        }
    }

    const ID: &str = "c1a0de00-0000-4000-a000-000000000201";

    fn log_in(home: &std::path::Path, project: &str) -> std::path::PathBuf {
        let dir = home.join("projects").join(project);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(format!("{ID}.jsonl"));
        std::fs::write(&file, "{}\n").unwrap();
        file
    }

    #[test]
    fn a_session_log_is_found_by_its_id_whatever_the_project_dir_is_called() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path().canonicalize().unwrap();
        let file = log_in(&home, "-any-encoding-of-a-cwd");
        assert_eq!(session_log(&home, ID), Some(file.canonicalize().unwrap()));
        assert_eq!(session_log(&home, "not-a-uuid"), None);
        assert_eq!(
            session_log(&home, "11111111-2222-4333-8444-555555555555"),
            None
        );
    }

    // Unix only: the link half makes a symlink.
    #[cfg(unix)]
    #[test]
    fn a_session_log_found_twice_or_through_a_link_is_refused() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path().canonicalize().unwrap();
        log_in(&home, "-a");
        log_in(&home, "-b");
        assert_eq!(
            session_log(&home, ID),
            None,
            "two logs with one id is ambiguous"
        );

        let linked = tempfile::tempdir().unwrap();
        let linked = linked.path().canonicalize().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let target = elsewhere.path().join("log.jsonl");
        std::fs::write(&target, "{}\n").unwrap();
        let dir = linked.join("projects/-a");
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(&target, dir.join(format!("{ID}.jsonl"))).unwrap();
        assert_eq!(session_log(&linked, ID), None);
        assert_eq!(session_log(std::path::Path::new("relative/home"), ID), None);
    }

    #[test]
    fn the_native_home_is_the_one_the_environment_names_else_the_default() {
        let d = descriptor(AgentCli::Claude);
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |key: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == key)
                    .map(|(_, v)| std::ffi::OsString::from(v))
            }
        };
        assert_eq!(
            d.native_home(env(&[
                ("HOME", "/Users/me"),
                ("CLAUDE_CONFIG_DIR", "/acct/claude")
            ])),
            Some("/acct/claude".into())
        );
        assert_eq!(
            d.native_home(env(&[("HOME", "/Users/me")])),
            Some("/Users/me/.claude".into())
        );
        assert_eq!(
            d.native_home(env(&[("CLAUDE_CONFIG_DIR", "relative")])),
            None
        );
        assert_eq!(
            descriptor(AgentCli::Codex).native_home(env(&[("HOME", "/Users/me")])),
            Some("/Users/me/.codex".into())
        );
        assert_eq!(
            descriptor(AgentCli::OpenCode).native_home(env(&[("HOME", "/Users/me")])),
            None
        );
    }

    #[test]
    fn private_settings_preserve_user_handlers_and_do_not_duplicate_observer() {
        let original = serde_json::json!({"permissions":{"allow":["Read"]},"hooks":{"Stop":[{"matcher":"*","hooks":[{"type":"command","command":"user-stop","timeout":42}]}]}});
        let mut settings = original.clone();
        compose_observer(&mut settings, "/app/helper").unwrap();
        let once = settings.clone();
        compose_observer(&mut settings, "/app/helper").unwrap();
        assert_eq!(once, settings);
        assert_eq!(settings["hooks"]["Stop"][0], original["hooks"]["Stop"][0]);
        assert_eq!(settings["permissions"], original["permissions"]);
    }

    #[test]
    fn normalization_drops_sensitive_content_and_names_the_subagent() {
        let raw = br#"{"hook_event_name":"Stop","session_id":"session","agent_id":"child","last_assistant_message":"SECRET","transcript_path":"SECRET","tool_input":{"password":"SECRET"}}"#;
        let report = Claude.normalize(raw, false).unwrap();
        assert_eq!(report.scope, Scope::Child);
        assert!(!serde_json::to_string(&report).unwrap().contains("SECRET"));
        for (event, expected) in [
            ("SubagentStart", Event::SubagentStarted),
            ("SubagentStop", Event::SubagentFinished),
        ] {
            let raw = serde_json::json!({"hook_event_name": event, "session_id": "s", "agent_id": "child", "agent_type": "general-purpose", "last_assistant_message": "SECRET"});
            let report = Claude
                .normalize(&serde_json::to_vec(&raw).unwrap(), false)
                .unwrap();
            assert_eq!(
                (report.event, report.scope, report.agent.as_deref()),
                (expected, Scope::Child, Some("child"))
            );
            assert!(!serde_json::to_string(&report).unwrap().contains("SECRET"));
        }
    }

    #[test]
    fn a_main_stop_lists_the_subagents_still_running_and_not_its_shells() {
        let stop = |tasks: serde_json::Value| {
            let raw = serde_json::json!({"hook_event_name": "Stop", "session_id": "s", "background_tasks": tasks});
            Claude
                .normalize(&serde_json::to_vec(&raw).unwrap(), false)
                .unwrap()
                .subagents
        };
        let tasks = serde_json::json!([
            {"id": "a1", "type": "subagent", "status": "running", "description": "SECRET"},
            {"id": "a2", "type": "subagent", "status": "completed"},
            {"id": "b1", "type": "shell", "status": "running", "command": "SECRET"},
        ]);
        assert_eq!(stop(tasks), Some(vec!["a1".to_owned()]));
        assert_eq!(stop(serde_json::json!([])), Some(vec![]));
        let unnamed = serde_json::json!([{"type": "subagent", "status": "running"}]);
        assert_eq!(stop(unnamed), None);
        let pending = serde_json::json!([{"id": "a3", "type": "subagent", "status": "pending"}]);
        assert_eq!(stop(pending), Some(vec!["a3".to_owned()]));
        // An id a report can't carry: the Stop still counts, its list does not.
        let long =
            serde_json::json!([{"id": "x".repeat(200), "type": "subagent", "status": "running"}]);
        assert_eq!(stop(long), None);
        let many: Vec<_> = (0..=crate::activity::MAX_SUBAGENTS)
            .map(|i| serde_json::json!({"id": format!("a{i}"), "type": "subagent", "status": "running"}))
            .collect();
        assert_eq!(stop(serde_json::json!(many)), None);
        let bare = Claude
            .normalize(br#"{"hook_event_name":"Stop","session_id":"s"}"#, false)
            .unwrap();
        assert_eq!(bare.subagents, None);
    }

    #[test]
    fn the_status_line_reads_documented_pro_max_windows_and_absence() {
        let windows = status_line_usage(br#"{"rate_limits":{"five_hour":{"used_percentage":25,"resets_at":200},"seven_day":{"used_percentage":50,"resets_at":300}}}"#)
            .unwrap()
            .unwrap();
        assert_eq!(
            windows
                .iter()
                .map(|w| (w.id.as_str(), w.used_percent, w.resets_at))
                .collect::<Vec<_>>(),
            [
                ("five_hour", Some(25.0), Some(200)),
                ("seven_day", Some(50.0), Some(300))
            ]
        );
        assert!(status_line_usage(br#"{"model":{"id":"x"}}"#)
            .unwrap()
            .is_none());
        assert!(status_line_usage(b"not json").is_err());
    }
}
