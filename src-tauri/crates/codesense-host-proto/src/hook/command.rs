// SPDX-License-Identifier: MIT
//! The hook commands CodeSense writes into Claude's settings: `codesense-bridge hook <verb>`
//! from the tab's host root, in the form the **target** host runs. A writer passes the target
//! of the host that will run the hook (a remote host is POSIX), never its own OS.
//!
//! Each command is guarded: a tab outside any host, or a host whose root has no bridge, runs a
//! hook that does nothing and succeeds, so a missing bridge allows as a missing hook does.

/// A terminal's host activity root, exported to every shell it runs. The root holds the
/// bridge the hooks run.
pub const HOST_ENV: &str = "CODESENSE_ACTIVITY_HOST";

/// The bridge's file name in a host's activity root, before the OS's executable suffix.
pub const BRIDGE: &str = "codesense-bridge";

/// How long Claude lets a hook run, in seconds.
const TIMEOUT_SECS: u64 = 5;

/// The `codesense-bridge hook` subcommands Claude's hooks run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Verb {
    /// Post the lifecycle event to the app ([`super::notify`]).
    Notify,
    /// Deny a call that would read a credential file ([`super::secret_guard`]).
    SecretGuard,
    /// Keep a turn going once when the agent hasn't answered the person in the chat
    /// ([`super::reply_check`]).
    ReplyCheck,
}

impl Verb {
    pub const ALL: [Verb; 3] = [Verb::Notify, Verb::SecretGuard, Verb::ReplyCheck];

    /// The subcommand as the bridge reads it.
    pub fn as_str(self) -> &'static str {
        match self {
            Verb::Notify => "notify",
            Verb::SecretGuard => "secret-guard",
            Verb::ReplyCheck => "reply-check",
        }
    }
}

/// The OS of the host that runs a hook.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HookTarget {
    /// Linux and macOS: Claude runs the command in a POSIX shell.
    Posix,
    /// Windows: the command names PowerShell as its shell, so it runs the same whether or not
    /// Git Bash is installed.
    Windows,
}

impl HookTarget {
    pub const ALL: [HookTarget; 2] = [HookTarget::Posix, HookTarget::Windows];

    /// The target for an OS named as `std::env::consts::OS` names it.
    pub fn for_os(os: &str) -> Self {
        if os == "windows" {
            HookTarget::Windows
        } else {
            HookTarget::Posix
        }
    }

    /// The target of the host this process runs on.
    pub fn local() -> Self {
        Self::for_os(std::env::consts::OS)
    }

    /// The bridge's file name in the target's activity root.
    pub fn bridge_file(self) -> String {
        match self {
            HookTarget::Posix => BRIDGE.to_string(),
            HookTarget::Windows => format!("{BRIDGE}.exe"),
        }
    }
}

/// One hook as a writer puts it into Claude's settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookCommand {
    pub command: String,
    /// Claude's hook `shell`, when the target needs one named.
    pub shell: Option<&'static str>,
    /// Claude's hook `onFailure`, when the target needs a failure to allow.
    pub on_failure: Option<&'static str>,
    /// The part of `command` that tells this verb's hook from any other on the target: the
    /// bridge path's closing quote and the subcommand.
    pub marker: String,
}

impl HookCommand {
    /// The settings entry that runs this hook.
    pub fn entry(&self) -> serde_json::Value {
        let mut entry = serde_json::json!({
            "type": "command",
            "command": self.command,
            "timeout": TIMEOUT_SECS,
        });
        if let Some(shell) = self.shell {
            entry["shell"] = shell.into();
        }
        if let Some(on_failure) = self.on_failure {
            entry["onFailure"] = on_failure.into();
        }
        entry
    }
}

/// The hook command running `codesense-bridge hook <verb>` on `target`.
///
/// - **POSIX:** `[ -x … ] && … || true`; `[` reads no stdin, so the hook's JSON reaches the
///   bridge.
/// - **Windows:** a PowerShell command (Claude's `shell: "powershell"`). It checks the variable
///   is set first: unset, the path would be `\codesense-bridge.exe` at the drive's root. The
///   path is double-quoted, since PowerShell never expands `$env:` inside single quotes, and
///   the bridge is run with the hook's own stdin, never a PowerShell string, so the payload's
///   bytes reach it unchanged. `onFailure: "continue"`: a hook that fails on Windows would
///   otherwise block the tool call. The guard's deny is its printed decision, not a failure.
pub fn command(verb: Verb, target: HookTarget) -> HookCommand {
    let verb = verb.as_str();
    let bridge = target.bridge_file();
    match target {
        HookTarget::Posix => {
            let path = format!("\"${HOST_ENV}/{bridge}\"");
            HookCommand {
                command: format!("[ -x {path} ] && {path} hook {verb} || true"),
                shell: None,
                on_failure: None,
                marker: format!("{bridge}\" hook {verb}"),
            }
        }
        HookTarget::Windows => {
            let path = format!("\"$env:{HOST_ENV}\\{bridge}\"");
            HookCommand {
                command: format!(
                    "if ($env:{HOST_ENV} -and (Test-Path -LiteralPath {path})) {{ & {path} hook {verb} }}; exit 0"
                ),
                shell: Some("powershell"),
                on_failure: Some("continue"),
                marker: format!("{bridge}\" hook {verb}"),
            }
        }
    }
}

/// The argument after the verb that carries a tab's hook token.
pub const TOKEN_ARG: &str = "--tab-token";

/// The header the bridge sends a tab's hook token in.
pub const TOKEN_HEADER: &str = "X-Codesense-Hook-Token";

/// A tab's hook token: minted for one launch, written only into that launch's own settings, so
/// the app takes a hook post for the tab only from the hooks its CLI runs. Letters and digits
/// alone, so it goes into a POSIX or PowerShell command line unquoted.
#[derive(Clone, PartialEq, Eq)]
pub struct HookToken(String);

impl HookToken {
    /// `token`, when it is 16 to 128 ASCII letters and digits.
    pub fn new(token: &str) -> Option<Self> {
        let valid =
            (16..=128).contains(&token.len()) && token.chars().all(|c| c.is_ascii_alphanumeric());
        valid.then(|| Self(token.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether `presented` is this token, compared in time that doesn't depend on where they
    /// differ.
    pub fn is_presented(&self, presented: &str) -> bool {
        let (a, b) = (presented.as_bytes(), self.0.as_bytes());
        a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
    }
}

impl std::fmt::Debug for HookToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("HookToken(..)")
    }
}

/// [`command`], with `token` after the verb, for one launch's own settings. Its marker is the
/// verb's, so it is the same hook to every check that finds one.
pub fn command_for_tab(verb: Verb, target: HookTarget, token: &HookToken) -> HookCommand {
    let plain = command(verb, target);
    let at = format!("hook {}", verb.as_str());
    let tokened = format!("{at} {TOKEN_ARG} {}", token.as_str());
    HookCommand {
        command: plain.command.replacen(&at, &tokened, 1),
        ..plain
    }
}

/// `command` without the hook token [`command_for_tab`] put in it: the command of the hook it
/// was made from, so an earlier launch's tokened hook is found and given a new token.
pub fn without_token(command: &str) -> String {
    let flag = format!(" {TOKEN_ARG} ");
    let Some(at) = command.find(&flag) else {
        return command.to_owned();
    };
    let rest = &command[at + flag.len()..];
    let end = rest
        .find(|c: char| !c.is_ascii_alphanumeric())
        .unwrap_or(rest.len());
    format!("{}{}", &command[..at], &rest[end..])
}

/// The hook token in a bridge hook's arguments after its verb, if any.
pub fn token_arg<I, S>(args: I) -> Option<HookToken>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        if arg.as_ref() == TOKEN_ARG {
            return HookToken::new(args.next()?.as_ref());
        }
    }
    None
}

/// The hook commands an earlier CodeSense wrote, each with the verb that replaces it. A
/// settings entry whose command is exactly one of these (never a command that only contains
/// one) is rewritten in place with [`command`].
pub const LEGACY_COMMANDS: &[(Verb, &str)] = &[
    (
        Verb::Notify,
        r#"[ -x "$CODESENSE_ACTIVITY_HOST/codesense-notify.sh" ] && "$CODESENSE_ACTIVITY_HOST/codesense-notify.sh" || true"#,
    ),
    (
        Verb::SecretGuard,
        r#"[ -x "$CODESENSE_ACTIVITY_HOST/codesense-secret-guard.sh" ] && "$CODESENSE_ACTIVITY_HOST/codesense-secret-guard.sh" || true"#,
    ),
];

/// The verb whose hook an earlier CodeSense wrote as exactly `command`.
pub fn legacy_verb(command: &str) -> Option<Verb> {
    LEGACY_COMMANDS
        .iter()
        .find(|(_, legacy)| *legacy == command)
        .map(|(verb, _)| *verb)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tab_token_rides_its_hooks_command_line_after_the_verb() {
        let token = HookToken::new("0123456789abcdefABCDEF").unwrap();
        assert_eq!(
            command_for_tab(Verb::Notify, HookTarget::Posix, &token).command,
            r#"[ -x "$CODESENSE_ACTIVITY_HOST/codesense-bridge" ] && "$CODESENSE_ACTIVITY_HOST/codesense-bridge" hook notify --tab-token 0123456789abcdefABCDEF || true"#
        );
        for target in HookTarget::ALL {
            for verb in Verb::ALL {
                let tokened = command_for_tab(verb, target, &token);
                let plain = command(verb, target);
                assert!(tokened.command.contains(&plain.marker), "{tokened:?}");
                assert_eq!(tokened.marker, plain.marker);
                assert_eq!(
                    (tokened.shell, tokened.on_failure),
                    (plain.shell, plain.on_failure)
                );
                assert_eq!(
                    tokened.command.matches(token.as_str()).count(),
                    1,
                    "{tokened:?}"
                );
            }
        }
        assert_eq!(format!("{token:?}"), "HookToken(..)", "never logged");
    }

    #[test]
    fn a_tokened_hook_without_its_token_is_the_hook_it_was_made_from() {
        let token = HookToken::new("0123456789abcdefABCDEF").unwrap();
        for target in HookTarget::ALL {
            for verb in Verb::ALL {
                let plain = command(verb, target).command;
                let tokened = command_for_tab(verb, target, &token).command;
                assert_eq!(without_token(&tokened), plain);
                assert_eq!(without_token(&plain), plain);
            }
        }
    }

    #[test]
    fn a_hook_token_is_letters_and_digits_only() {
        for refused in [
            "",
            "short",
            "0123456789abcdef $(id)",
            "0123456789abcdef;x",
            &"a".repeat(129),
        ] {
            assert_eq!(HookToken::new(refused), None, "{refused:?}");
        }
        assert!(HookToken::new(&"a".repeat(16)).is_some());
    }

    #[test]
    fn the_token_is_read_from_the_hooks_arguments() {
        let token = |args: &[&str]| token_arg(args).map(|t| t.as_str().to_owned());
        assert_eq!(
            token(&["--tab-token", "tabtokenfortests"]).as_deref(),
            Some("tabtokenfortests")
        );
        assert_eq!(token(&[]), None);
        assert_eq!(token(&["--tab-token"]), None);
        assert_eq!(token(&["--tab-token", "not a token"]), None);
    }

    #[test]
    fn each_target_writes_its_own_form() {
        let rows = [
            (
                Verb::Notify,
                HookTarget::Posix,
                r#"[ -x "$CODESENSE_ACTIVITY_HOST/codesense-bridge" ] && "$CODESENSE_ACTIVITY_HOST/codesense-bridge" hook notify || true"#,
                None,
                None,
            ),
            (
                Verb::SecretGuard,
                HookTarget::Posix,
                r#"[ -x "$CODESENSE_ACTIVITY_HOST/codesense-bridge" ] && "$CODESENSE_ACTIVITY_HOST/codesense-bridge" hook secret-guard || true"#,
                None,
                None,
            ),
            (
                Verb::ReplyCheck,
                HookTarget::Posix,
                r#"[ -x "$CODESENSE_ACTIVITY_HOST/codesense-bridge" ] && "$CODESENSE_ACTIVITY_HOST/codesense-bridge" hook reply-check || true"#,
                None,
                None,
            ),
            (
                Verb::ReplyCheck,
                HookTarget::Windows,
                r#"if ($env:CODESENSE_ACTIVITY_HOST -and (Test-Path -LiteralPath "$env:CODESENSE_ACTIVITY_HOST\codesense-bridge.exe")) { & "$env:CODESENSE_ACTIVITY_HOST\codesense-bridge.exe" hook reply-check }; exit 0"#,
                Some("powershell"),
                Some("continue"),
            ),
            (
                Verb::Notify,
                HookTarget::Windows,
                r#"if ($env:CODESENSE_ACTIVITY_HOST -and (Test-Path -LiteralPath "$env:CODESENSE_ACTIVITY_HOST\codesense-bridge.exe")) { & "$env:CODESENSE_ACTIVITY_HOST\codesense-bridge.exe" hook notify }; exit 0"#,
                Some("powershell"),
                Some("continue"),
            ),
            (
                Verb::SecretGuard,
                HookTarget::Windows,
                r#"if ($env:CODESENSE_ACTIVITY_HOST -and (Test-Path -LiteralPath "$env:CODESENSE_ACTIVITY_HOST\codesense-bridge.exe")) { & "$env:CODESENSE_ACTIVITY_HOST\codesense-bridge.exe" hook secret-guard }; exit 0"#,
                Some("powershell"),
                Some("continue"),
            ),
        ];
        for (verb, target, written, shell, on_failure) in rows {
            let hook = command(verb, target);
            assert_eq!(hook.command, written, "{verb:?} {target:?}");
            assert_eq!(hook.shell, shell, "{verb:?} {target:?}");
            assert_eq!(hook.on_failure, on_failure, "{verb:?} {target:?}");
        }
    }

    #[test]
    fn markers_carry_the_subcommand() {
        let rows = [
            (
                Verb::Notify,
                HookTarget::Posix,
                r#"codesense-bridge" hook notify"#,
            ),
            (
                Verb::SecretGuard,
                HookTarget::Posix,
                r#"codesense-bridge" hook secret-guard"#,
            ),
            (
                Verb::ReplyCheck,
                HookTarget::Posix,
                r#"codesense-bridge" hook reply-check"#,
            ),
            (
                Verb::Notify,
                HookTarget::Windows,
                r#"codesense-bridge.exe" hook notify"#,
            ),
            (
                Verb::SecretGuard,
                HookTarget::Windows,
                r#"codesense-bridge.exe" hook secret-guard"#,
            ),
        ];
        for (verb, target, marker) in rows {
            let hook = command(verb, target);
            assert_eq!(hook.marker, marker, "{verb:?} {target:?}");
            assert!(hook.command.contains(&hook.marker), "{verb:?} {target:?}");
        }
    }

    /// A status entry never passes for the guard, or the guard for a status entry, on either
    /// target.
    #[test]
    fn no_verbs_command_holds_another_verbs_marker() {
        for target in HookTarget::ALL {
            for other_target in HookTarget::ALL {
                for verb in Verb::ALL {
                    for other in Verb::ALL.into_iter().filter(|other| *other != verb) {
                        let hook = command(verb, target);
                        let marker = command(other, other_target).marker;
                        assert!(
                            !hook.command.contains(&marker),
                            "{verb:?} on {target:?} holds {other:?}'s marker on {other_target:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn the_entry_names_shell_and_on_failure_only_where_the_target_needs_them() {
        let posix = command(Verb::Notify, HookTarget::Posix);
        assert_eq!(
            posix.entry(),
            serde_json::json!({"type": "command", "command": posix.command, "timeout": 5})
        );
        let windows = command(Verb::SecretGuard, HookTarget::Windows);
        assert_eq!(
            windows.entry(),
            serde_json::json!({
                "type": "command",
                "command": windows.command,
                "timeout": 5,
                "shell": "powershell",
                "onFailure": "continue",
            })
        );
    }

    #[test]
    fn the_target_follows_the_os_name() {
        assert_eq!(HookTarget::for_os("windows"), HookTarget::Windows);
        assert_eq!(HookTarget::for_os("macos"), HookTarget::Posix);
        assert_eq!(HookTarget::for_os("linux"), HookTarget::Posix);
    }

    #[test]
    fn only_a_whole_legacy_command_is_legacy() {
        for (verb, legacy) in LEGACY_COMMANDS {
            assert_eq!(legacy_verb(legacy), Some(*verb));
            assert_eq!(legacy_verb(&format!("{legacy}; echo mine")), None);
            assert_eq!(legacy_verb(&format!(" {legacy}")), None);
        }
        assert_eq!(legacy_verb(".claude/hooks/codesense-notify.sh"), None);
        for target in HookTarget::ALL {
            for verb in Verb::ALL {
                assert_eq!(legacy_verb(&command(verb, target).command), None);
            }
        }
    }
}
