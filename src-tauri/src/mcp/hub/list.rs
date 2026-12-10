// SPDX-License-Identifier: MIT
//! The server list: `config/mcp-servers.yml`, one entry per MCP server. A bad entry is kept and
//! reports its own reason, so the others still work.
//!
//! An entry is reached by `url` (HTTP) or started from `command` (stdio), never both:
//!
//! ```yaml
//! servers:
//!   - id: linear
//!     url: https://mcp.example.com/mcp
//!     auth: oauth
//!     read_tools: [list_issues]
//!   - id: files
//!     command: /usr/local/bin/files-mcp
//!     args: [--root, /srv/data]
//!     env: { GITHUB_TOKEN: "$GITHUB_TOKEN", LOG_LEVEL: info }
//!     cwd: /srv/data
//!   - id: google-workspace
//!     command: /usr/local/bin/workspace-mcp
//!     sign_in:
//!       tool: start_google_auth
//!       args: { service_name: Gmail }
//!       when: [start_google_auth, "ACTION REQUIRED: Google Authentication"]
//! ```
//!
//! `sign_in` is for a server that runs its own login (OAuth the hub never sees): `tool` starts
//! it, with `args`, and an error from the server whose text holds any of `when` (by default the
//! tool's name) means the person must sign in again. `mcp_login` then calls that tool.
//!
//! `env` values are `"$NAME"`, a variable of the app's own environment, or a plain value that is
//! not a secret. A secret belongs in the person's environment or launcher script, never in this
//! file: a literal value for a name that looks like a secret (token, secret, key, password,
//! bearer) is refused. `read_tools` names tools a dashboard tile may call although the server
//! does not mark them read-only.
use serde::Deserialize;
use std::collections::BTreeMap;

/// How a server is logged in to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AuthKind {
    None,
    Bearer,
    Oauth,
}

impl AuthKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Bearer => "bearer",
            Self::Oauth => "oauth",
        }
    }
}

/// One `env` value of a command entry.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum EnvValue {
    /// `"$NAME"`: the app's own variable `NAME`, read when the server starts.
    Ref(String),
    /// A plain value that is not a secret.
    Literal(String),
}

impl EnvValue {
    /// The value as the list writes it: `$NAME` for a reference, else the plain value.
    pub(crate) fn written(&self) -> String {
        match self {
            Self::Ref(from) => format!("${from}"),
            Self::Literal(text) => text.clone(),
        }
    }
}

/// How a command (stdio) server is started.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Command {
    pub(crate) command: String,
    pub(crate) args: Vec<String>,
    pub(crate) env: Vec<(String, EnvValue)>,
    pub(crate) cwd: Option<String>,
}

impl Command {
    /// The command and its arguments as one line, quoted where a word needs it.
    pub(crate) fn line(&self) -> String {
        std::iter::once(&self.command)
            .chain(&self.args)
            .map(|word| quote(word))
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// The names of the variables the server is given; never their values.
    pub(crate) fn env_names(&self) -> Vec<String> {
        self.env.iter().map(|(name, _)| name.clone()).collect()
    }

    /// Each variable as `NAME=value` as written in the list: a `$NAME` reference, or a plain
    /// value the loader accepted as not a secret. Never what a reference resolves to.
    pub(crate) fn env_as_written(&self) -> Vec<String> {
        self.env
            .iter()
            .map(|(name, value)| format!("{name}={}", value.written()))
            .collect()
    }

    /// A digest of what runs: command, arguments, `env` as written (names and `$` references,
    /// never the values those resolve to) and `cwd`. An approval holds for one digest, so a
    /// changed command needs approval again.
    pub(crate) fn digest(&self) -> String {
        use sha2::Digest;
        let env: Vec<(&str, String)> = self
            .env
            .iter()
            .map(|(name, value)| (name.as_str(), value.written()))
            .collect();
        let text = serde_json::json!([self.command, self.args, env, self.cwd]).to_string();
        let hash = sha2::Sha256::digest(text.as_bytes());
        hash.iter().map(|b| format!("{b:02x}")).collect()
    }
}

fn quote(word: &str) -> String {
    let plain = !word.is_empty()
        && word
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./=:@,+%".contains(&b));
    if plain {
        word.to_string()
    } else {
        format!("'{}'", word.replace('\'', "'\\''"))
    }
}

/// Whether `text` names something that looks like a secret.
pub(crate) fn secret_like(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ["token", "secret", "key", "password", "bearer"]
        .iter()
        .any(|word| lower.contains(word))
}

/// Where a server is reached.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Source {
    Http {
        url: String,
    },
    /// Started as a child process that speaks MCP on stdin and stdout.
    Stdio(Command),
    /// Why the entry cannot be used; shown as `Error: <reason>`.
    Invalid(String),
}

// No Debug: the URL may carry a secret.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) auth: AuthKind,
    pub(crate) source: Source,
    /// A client id the team registered with the server (OAuth); tried before any other.
    pub(crate) client_id: Option<String>,
    /// Tools a tile may call although the server does not mark them read-only.
    pub(crate) read_tools: Vec<String>,
    /// Where `mcp_import` found the server (`claude`, `agents`); `None` for one added by hand.
    pub(crate) imported_from: Option<String>,
    /// How a server that runs its own login is signed in to again.
    pub(crate) sign_in: Option<SignIn>,
}

/// A server's own sign-in: the tool that starts it, its arguments, and the texts of the
/// server's errors that mean the person must sign in again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SignIn {
    pub(crate) tool: String,
    pub(crate) args: serde_json::Map<String, serde_json::Value>,
    pub(crate) when: Vec<String>,
}

impl SignIn {
    /// Whether a server's error text asks the person to sign in again.
    pub(crate) fn asked_by(&self, said: &str) -> bool {
        for want in &self.when {
            if str::contains(said, String::as_str(want)) {
                return true;
            }
        }
        false
    }
}

impl Entry {
    /// The URL without userinfo, query or fragment: safe to show.
    pub(crate) fn display_url(&self) -> Option<String> {
        let Source::Http { url } = &self.source else {
            return None;
        };
        let mut parsed = url::Url::parse(url).ok()?;
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
        parsed.set_query(None);
        parsed.set_fragment(None);
        Some(parsed.to_string())
    }

    pub(crate) fn command(&self) -> Option<&Command> {
        match &self.source {
            Source::Stdio(command) => Some(command),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
struct Raw {
    id: Option<String>,
    url: Option<String>,
    name: Option<String>,
    auth: Option<String>,
    command: Option<String>,
    args: Option<Vec<String>>,
    env: Option<BTreeMap<String, String>>,
    cwd: Option<String>,
    client_id: Option<String>,
    read_tools: Option<Vec<String>>,
    imported_from: Option<String>,
    sign_in: Option<RawSignIn>,
}

#[derive(Deserialize)]
struct RawSignIn {
    tool: String,
    args: Option<serde_json::Map<String, serde_json::Value>>,
    when: Option<Vec<String>>,
}

fn sign_in_of(raw: RawSignIn) -> Result<SignIn, String> {
    let tool: String = str::to_string(str::trim(&raw.tool));
    if str::is_empty(&tool) {
        return Err(String::from(
            "sign_in needs the tool that starts the server's sign-in",
        ));
    }
    let when: Vec<String> = Option::unwrap_or_else(raw.when, || vec![String::clone(&tool)]);
    let blank = Iterator::any(&mut <[String]>::iter(&when), |w| {
        str::is_empty(str::trim(w))
    });
    if Vec::is_empty(&when) || blank {
        return Err(String::from(
            "sign_in.when lists the texts of the server's sign-in errors",
        ));
    }
    Ok(SignIn {
        tool,
        args: Option::unwrap_or_default(raw.args),
        when,
    })
}

fn valid_env_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn command_of(raw: &Raw, command: &str) -> Result<Command, String> {
    if command.trim().is_empty() {
        return Err("command is empty".into());
    }
    let mut env = Vec::new();
    for (name, value) in raw.env.clone().unwrap_or_default() {
        if !valid_env_name(&name) {
            return Err(format!("env name {name} is not a valid variable name"));
        }
        let value = match value.strip_prefix('$') {
            Some(from) if valid_env_name(from) => EnvValue::Ref(from.to_string()),
            Some(_) => return Err(format!("env {name}: write a reference as \"$NAME\"")),
            None if secret_like(&name) => {
                return Err(format!(
                    "env {name} looks like a secret: write \"${name}\" and set it in your environment, not in this file"
                ))
            }
            None => EnvValue::Literal(value),
        };
        env.push((name, value));
    }
    if let Some(cwd) = &raw.cwd {
        if !std::path::Path::new(cwd).is_absolute() {
            return Err("cwd must be an absolute path".into());
        }
    }
    Ok(Command {
        command: command.to_string(),
        args: raw.args.clone().unwrap_or_default(),
        env,
        cwd: raw.cwd.clone(),
    })
}

pub(super) fn check_url(raw: &str) -> Result<(), String> {
    let url = url::Url::parse(raw).map_err(|_| "url is not a valid URL".to_string())?;
    let local = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    match url.scheme() {
        "https" => Ok(()),
        "http" if local => Ok(()),
        "http" => Err("url must be https (http is only for localhost)".into()),
        _ => Err("url must be https".into()),
    }
}

fn entry(index: usize, value: serde_yaml::Value, seen: &mut Vec<String>) -> Entry {
    let fallback = format!("entry-{}", index + 1);
    let bad = |id: String, reason: &str| Entry {
        name: id.clone(),
        id,
        auth: AuthKind::None,
        source: Source::Invalid(reason.to_string()),
        client_id: None,
        read_tools: Vec::new(),
        imported_from: None,
        sign_in: None,
    };
    let raw: Raw = match serde_yaml::from_value(value) {
        Ok(raw) => raw,
        Err(_) => return bad(fallback, "entry is not a valid server entry"),
    };
    let Some(id) = raw.id.clone() else {
        return bad(fallback, "entry has no id");
    };
    // One grammar with the `mcp:call:<server>` capability, so every id a list holds can be granted.
    if !crate::verbs::capabilities::valid_server_id(&id) {
        return bad(
            id,
            "id must start with a-z or 0-9 and use only a-z, 0-9, _ and -, at most 64 characters",
        );
    }
    if id == "codesense" {
        return bad(id, "id codesense is reserved");
    }
    if seen.contains(&id) {
        return bad(id, "id is already used by an earlier entry");
    }
    seen.push(id.clone());
    let auth = match raw.auth.as_deref() {
        None | Some("none") => AuthKind::None,
        Some("bearer") => AuthKind::Bearer,
        Some("oauth") => AuthKind::Oauth,
        Some(_) => return bad(id, "auth must be none, bearer or oauth"),
    };
    let name = raw.name.clone().unwrap_or_else(|| id.clone());
    let source = match (&raw.url, &raw.command) {
        (Some(_), Some(_)) => Source::Invalid("entry has both url and command".into()),
        (Some(url), None) => match check_url(url) {
            Ok(()) => Source::Http { url: url.clone() },
            Err(reason) => Source::Invalid(reason),
        },
        // A command server owns its own login: the app never sends it a token.
        (None, Some(_)) if auth != AuthKind::None => {
            Source::Invalid("auth is for url entries; a command server logs in on its own".into())
        }
        (None, Some(command)) => match command_of(&raw, command) {
            Ok(command) => Source::Stdio(command),
            Err(reason) => Source::Invalid(reason),
        },
        (None, None) => Source::Invalid("entry has no url or command".into()),
    };
    let sign_in = match Option::transpose(Option::map(raw.sign_in, sign_in_of)) {
        Ok(Some(_)) if auth == AuthKind::Oauth => {
            return bad(
                id,
                "sign_in is for a server that runs its own login, not auth: oauth",
            )
        }
        Ok(sign_in) => sign_in,
        Err(reason) => return bad(id, &reason),
    };
    Entry {
        id,
        name,
        auth,
        source,
        client_id: raw.client_id.filter(|id| !id.trim().is_empty()),
        read_tools: raw.read_tools.unwrap_or_default(),
        imported_from: raw.imported_from,
        sign_in,
    }
}

/// The entries of one file's text. `Err` only when the file as a whole is unusable.
pub(crate) fn parse(text: &str) -> Result<Vec<Entry>, String> {
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let root: serde_yaml::Value =
        serde_yaml::from_str(text).map_err(|_| "mcp-servers.yml is not valid YAML".to_string())?;
    let servers = match root.get("servers") {
        None | Some(serde_yaml::Value::Null) => return Ok(Vec::new()),
        Some(serde_yaml::Value::Sequence(items)) => items.clone(),
        Some(_) => return Err("mcp-servers.yml: servers must be a list".into()),
    };
    let mut seen = Vec::new();
    Ok(servers
        .into_iter()
        .enumerate()
        .map(|(i, v)| entry(i, v, &mut seen))
        .collect())
}
