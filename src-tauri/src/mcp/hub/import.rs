// SPDX-License-Identifier: MIT
//! `mcp_import`: the MCP servers a person already set up elsewhere, as hub entries. Two sources:
//!
//! - `claude`: the Claude config (`~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`), its
//!   top-level `mcpServers` and each project's `mcpServers`.
//! - `agents`: the servers the active team's agents name in `mcp.servers`, each resolved to its
//!   definition in that same Claude config. A name with no definition is listed as unresolved.
//!
//! Only names, the transport, a URL without its userinfo, secret-looking query parameters or
//! fragment, the command and its arguments, and the NAMES of env variables and headers are ever
//! read out. No env or header value is returned or written: a written stdio entry passes each
//! variable by reference (`NAME: "$NAME"`), and a server whose arguments look like they carry a
//! secret is shown redacted and not imported. A bare command (`npx`, `uvx`) is written as the
//! absolute path the person's login-shell PATH resolves it to, since the app's own PATH may not
//! hold it.
use super::list::secret_like;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Transport {
    Http,
    Stdio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AuthGuess {
    None,
    BearerEnv,
    Oauth,
    ServerOwned,
}

impl AuthGuess {
    fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::BearerEnv => "bearer-env",
            Self::Oauth => "oauth",
            Self::ServerOwned => "server-owned",
        }
    }
}

/// One server found in a source. Holds no env or header value and no secret-looking argument
/// or URL parameter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Found {
    pub(crate) id: String,
    /// `user` (top-level) or `project`.
    pub(crate) scope: &'static str,
    pub(crate) transport: Transport,
    /// A URL to write: no userinfo, no secret-looking query parameter, no fragment.
    pub(crate) url: Option<String>,
    /// The command as written in the source, and the absolute path it resolves to.
    pub(crate) command: Option<String>,
    pub(crate) resolved: Option<String>,
    pub(crate) args: Vec<String>,
    pub(crate) env_names: Vec<String>,
    pub(crate) header_names: Vec<String>,
    pub(crate) auth: AuthGuess,
    /// Why it cannot be imported as it is.
    pub(crate) blocked: Option<String>,
}

const REDACTED: &str = "[redacted]";

/// The Claude config's path: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`.
pub(crate) fn claude_config_path() -> Option<PathBuf> {
    match std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir).join(".claude.json")),
        None => dirs::home_dir().map(|home| home.join(".claude.json")),
    }
}

/// The Claude config, read whole and kept in memory only; `Null` when there is none.
pub(crate) fn read_claude_config(path: &Path) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            serde_json::from_str(&text).map_err(|_| "the Claude config is not valid JSON".into())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(_) => Err("the Claude config could not be read".into()),
    }
}

/// `name` as a hub id: lowercase, `a-z`, `0-9` and `-` only, at most
/// [`MAX_SERVER_ID_LEN`](crate::verbs::capabilities::MAX_SERVER_ID_LEN) characters. `None` when
/// nothing is left, and for `codesense` (the app's own server).
pub(crate) fn hub_id(name: &str) -> Option<String> {
    let mut id = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            id.push(c.to_ascii_lowercase());
        } else if !id.ends_with('-') {
            id.push('-');
        }
    }
    let id = id.trim_start_matches('-');
    let id = id[..id.len().min(crate::verbs::capabilities::MAX_SERVER_ID_LEN)]
        .trim_end_matches('-')
        .to_string();
    (!id.is_empty() && id != "codesense").then_some(id)
}

/// Whether `arg` (after `prev`) looks like it carries a secret: `--token=…`, the value after a
/// secret-looking flag, a known token prefix, or a header line such as `Authorization: Bearer …`.
fn secret_arg(prev: Option<&str>, arg: &str) -> bool {
    if arg.split_once('=').is_some_and(|(key, _)| secret_like(key)) {
        return true;
    }
    if prev.is_some_and(|p| p.starts_with('-') && !p.contains('=') && secret_like(p)) {
        return true;
    }
    if arg.contains(char::is_whitespace) && secret_like(arg) {
        return true;
    }
    const PREFIXES: [&str; 9] = [
        "sk-",
        "ghp_",
        "gho_",
        "ghs_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "AKIA",
    ];
    PREFIXES.iter().any(|p| arg.starts_with(p))
}

/// `args` with each secret-looking one replaced, and whether any was.
fn redact_args(args: &[String]) -> (Vec<String>, bool) {
    let mut found = false;
    let shown = args
        .iter()
        .enumerate()
        .map(|(i, arg)| {
            let prev = i.checked_sub(1).map(|p| args[p].as_str());
            if secret_arg(prev, arg) {
                found = true;
                REDACTED.to_string()
            } else {
                arg.clone()
            }
        })
        .collect();
    (shown, found)
}

/// The absolute path `command` runs as: itself when it has a `/`, else the first executable
/// file of that name in `dirs`.
pub(crate) fn resolve_command(command: &str, dirs: &[PathBuf]) -> Option<String> {
    if command.contains('/') {
        return Path::new(command)
            .is_absolute()
            .then(|| command.to_string());
    }
    dirs.iter()
        .map(|dir| dir.join(command))
        .find(|path| executable(path))
        .map(|path| path.display().to_string())
}

fn executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

/// The directories a bare command is looked up in: the person's login-shell PATH first, then
/// the app's own. Blocking (the login-shell probe spawns a shell once).
pub(crate) fn search_dirs() -> Vec<PathBuf> {
    let login = crate::commands::deps::cached_login_shell_path();
    let own = std::env::var("PATH").ok();
    login
        .iter()
        .chain(own.iter())
        .flat_map(|paths| std::env::split_paths(paths).collect::<Vec<_>>())
        .collect()
}

/// `url` safe to write and show: no userinfo, no secret-looking query parameter, no fragment;
/// and whether anything secret-looking was taken out.
fn clean_url(raw: &str) -> Option<(String, bool)> {
    let mut url = url::Url::parse(raw).ok()?;
    let mut removed = !url.username().is_empty() || url.password().is_some();
    let _ = url.set_username("");
    let _ = url.set_password(None);
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| {
            let secret = secret_like(key);
            removed |= secret;
            !secret
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    url.set_fragment(None);
    Some((url.to_string(), removed))
}

fn local(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| {
        matches!(
            u.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
        )
    })
}

fn keys(value: &Value, field: &str) -> Vec<String> {
    value
        .get(field)
        .and_then(Value::as_object)
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default()
}

/// One definition from a Claude config's `mcpServers`, without any value it holds.
fn found(name: &str, scope: &'static str, def: &Value, dirs: &[PathBuf]) -> Option<Found> {
    let id = hub_id(name)?;
    let mut found = Found {
        id,
        scope,
        transport: Transport::Http,
        url: None,
        command: None,
        resolved: None,
        args: Vec::new(),
        env_names: keys(def, "env"),
        header_names: keys(def, "headers"),
        auth: AuthGuess::None,
        blocked: None,
    };
    if let Some(command) = def.get("command").and_then(Value::as_str) {
        let args: Vec<String> = def
            .get("args")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        let (args, secret) = redact_args(&args);
        found.transport = Transport::Stdio;
        found.auth = AuthGuess::ServerOwned;
        found.command = Some(command.to_string());
        found.resolved = resolve_command(command, dirs);
        found.args = args;
        if secret {
            found.blocked = Some(
                "an argument looks like a secret: add the server by hand and pass the secret \
                 through your environment"
                    .into(),
            );
        } else if found.resolved.is_none() {
            found.blocked = Some("the command was not found on your PATH".into());
        } else if let Some(bad) = found
            .env_names
            .iter()
            .find(|n| !n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        {
            found.blocked = Some(format!("env name {bad} is not a valid variable name"));
        }
        return Some(found);
    }
    let Some(raw) = def.get("url").and_then(Value::as_str) else {
        found.blocked = Some("the definition has no url or command".into());
        return Some(found);
    };
    let Some((url, removed)) = clean_url(raw) else {
        found.blocked = Some("the url is not a valid URL".into());
        return Some(found);
    };
    let secret_header = found
        .header_names
        .iter()
        .any(|h| h.eq_ignore_ascii_case("authorization") || secret_like(h));
    found.auth = if removed || secret_header {
        AuthGuess::BearerEnv
    } else if local(&url) {
        AuthGuess::None
    } else {
        AuthGuess::Oauth
    };
    found.url = Some(url);
    Some(found)
}

fn servers_of<'a>(value: &'a Value) -> impl Iterator<Item = (&'a String, &'a Value)> {
    value
        .get("mcpServers")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
}

/// Every server in a Claude config: the top-level ones first, then each project's (projects in
/// key order). An id met twice keeps its first definition.
pub(crate) fn from_claude(config: &Value, dirs: &[PathBuf]) -> Vec<Found> {
    let mut all: Vec<Found> = Vec::new();
    let mut add = |name: &String, scope, def: &Value| {
        if let Some(f) = found(name, scope, def, dirs) {
            if !all.iter().any(|seen| seen.id == f.id) {
                all.push(f);
            }
        }
    };
    for (name, def) in servers_of(config) {
        add(name, "user", def);
    }
    let mut projects: Vec<(&String, &Value)> = config
        .get("projects")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .collect();
    projects.sort_by(|a, b| a.0.cmp(b.0));
    for (_, project) in projects {
        for (name, def) in servers_of(project) {
            add(name, "project", def);
        }
    }
    all
}

/// The servers the agents name, resolved in the Claude config; the names with no definition
/// come back as unresolved.
pub(crate) fn from_agents(
    config: &Value,
    names: &[String],
    dirs: &[PathBuf],
) -> (Vec<Found>, Vec<String>) {
    let known = from_claude(config, dirs);
    let mut picked: Vec<Found> = Vec::new();
    let mut unresolved = Vec::new();
    for name in names {
        match hub_id(name).and_then(|id| known.iter().find(|f| f.id == id)) {
            Some(f) if !picked.iter().any(|p| p.id == f.id) => picked.push(f.clone()),
            Some(_) => {}
            None if !unresolved.contains(name) => unresolved.push(name.clone()),
            None => {}
        }
    }
    (picked, unresolved)
}

/// A dry-run row. Never holds an env or header value.
pub(crate) fn row(found: &Found, already_in_hub: bool) -> Value {
    let (transport, url_or_command) = match found.transport {
        Transport::Http => (
            "http",
            found.url.as_deref().map(display_url).unwrap_or_default(),
        ),
        Transport::Stdio => {
            let command = found
                .resolved
                .clone()
                .or_else(|| found.command.clone())
                .unwrap_or_default();
            let line = std::iter::once(command)
                .chain(found.args.iter().cloned())
                .collect::<Vec<_>>()
                .join(" ");
            ("stdio", line)
        }
    };
    let mut row = json!({
        "id": found.id,
        "scope": found.scope,
        "transport": transport,
        "url_or_command": url_or_command,
        "auth_guess": found.auth.as_str(),
        "env_names": found.env_names,
        "header_names": found.header_names,
        "already_in_hub": already_in_hub,
    });
    if let Some(reason) = &found.blocked {
        row["blocked"] = json!(reason);
    }
    row
}

/// The URL without its query: what a row shows.
fn display_url(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(mut parsed) => {
            parsed.set_query(None);
            parsed.to_string()
        }
        Err(_) => String::new(),
    }
}

/// The hub entry for `found`, and a note for the person when the server needs a token set.
pub(crate) fn entry(found: &Found, source: &str) -> (serde_yaml::Value, Option<String>) {
    let mut map = serde_yaml::Mapping::new();
    let mut put = |key: &str, value: serde_yaml::Value| {
        map.insert(serde_yaml::Value::String(key.into()), value);
    };
    put("id", found.id.clone().into());
    let mut note = None;
    match found.transport {
        Transport::Http => {
            put("url", found.url.clone().unwrap_or_default().into());
            match found.auth {
                AuthGuess::BearerEnv => {
                    put("auth", "bearer".into());
                    note = Some(format!(
                        "{} took its token from a header, an env variable or the url: store the \
                         token in the Keychain item codesense-mcp / {}, or set auth to oauth \
                         and run mcp_login",
                        found.id, found.id
                    ));
                }
                AuthGuess::Oauth => put("auth", "oauth".into()),
                AuthGuess::None | AuthGuess::ServerOwned => {}
            }
        }
        Transport::Stdio => {
            let command = found.resolved.clone().or_else(|| found.command.clone());
            put("command", command.unwrap_or_default().into());
            if !found.args.is_empty() {
                put(
                    "args",
                    serde_yaml::Value::Sequence(
                        found.args.iter().map(|a| a.clone().into()).collect(),
                    ),
                );
            }
            if !found.env_names.is_empty() {
                let env: serde_yaml::Mapping = found
                    .env_names
                    .iter()
                    .map(|name| (name.clone().into(), format!("${name}").into()))
                    .collect();
                put("env", serde_yaml::Value::Mapping(env));
            }
            note = Some(format!(
                "{} starts only after you approve its command with mcp_approve",
                found.id
            ));
        }
    }
    put("imported_from", source.into());
    (serde_yaml::Value::Mapping(map), note)
}

fn render(entries: &[serde_yaml::Value], indent: usize) -> Result<String, String> {
    let text = serde_yaml::to_string(&serde_yaml::Value::Sequence(entries.to_vec()))
        .map_err(|_| "the entries could not be written".to_string())?;
    let pad = " ".repeat(indent);
    Ok(text.lines().map(|line| format!("{pad}{line}\n")).collect())
}

fn server_count(text: &str) -> Option<usize> {
    let root: serde_yaml::Value = serde_yaml::from_str(text).ok()?;
    match root.get("servers") {
        None | Some(serde_yaml::Value::Null) => Some(0),
        Some(serde_yaml::Value::Sequence(items)) => Some(items.len()),
        Some(_) => None,
    }
}

/// `text` (the list file) with `entries` added at the end of `servers`. The file's own text,
/// comments included, is kept when `servers` is its last top-level key; otherwise it is
/// rewritten from its parsed form.
pub(crate) fn append(text: &str, entries: &[serde_yaml::Value]) -> Result<String, String> {
    if text.trim().is_empty() {
        return Ok(format!("servers:\n{}", render(entries, 2)?));
    }
    let before = server_count(text).ok_or("mcp-servers.yml: servers must be a list")?;
    let lines: Vec<&str> = text.lines().collect();
    let at = lines.iter().position(|l| l.trim_end() == "servers:");
    let last_key = at.is_some_and(|at| {
        lines[at + 1..]
            .iter()
            .all(|l| l.trim().is_empty() || l.starts_with([' ', '-', '#']))
    });
    let mut appended = None;
    if let (Some(at), true) = (at, last_key) {
        let indent = lines[at + 1..]
            .iter()
            .find(|l| l.trim_start().starts_with("- "))
            .map(|l| l.len() - l.trim_start().len())
            .unwrap_or(2);
        let mut out = text.to_string();
        if !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&render(entries, indent)?);
        appended = Some(out);
    } else if at.is_none() && !text.contains("servers") {
        let mut out = text.to_string();
        if !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&format!("servers:\n{}", render(entries, 2)?));
        appended = Some(out);
    }
    if let Some(out) = appended {
        if server_count(&out) == Some(before + entries.len()) {
            return Ok(out);
        }
    }
    let mut root: serde_yaml::Value =
        serde_yaml::from_str(text).map_err(|_| "mcp-servers.yml is not valid YAML")?;
    let map = root
        .as_mapping_mut()
        .ok_or("mcp-servers.yml must be a mapping")?;
    let servers = map
        .entry("servers".into())
        .or_insert(serde_yaml::Value::Sequence(Vec::new()));
    if servers.is_null() {
        *servers = serde_yaml::Value::Sequence(Vec::new());
    }
    servers
        .as_sequence_mut()
        .ok_or("mcp-servers.yml: servers must be a list")?
        .extend(entries.iter().cloned());
    serde_yaml::to_string(&root).map_err(|_| "the entries could not be written".into())
}
