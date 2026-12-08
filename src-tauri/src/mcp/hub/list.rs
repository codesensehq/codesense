// SPDX-License-Identifier: MIT
//! The server list: `config/mcp-servers.yml`, one entry per MCP server. A bad entry is kept and
//! reports its own reason, so the others still work.
use serde::Deserialize;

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

/// Where a server is reached.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Source {
    Http { url: String },
    /// Parsed, not run in this slice.
    Stdio,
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
}

#[derive(Deserialize)]
struct Raw {
    id: Option<String>,
    url: Option<String>,
    name: Option<String>,
    auth: Option<String>,
    command: Option<String>,
    client_id: Option<String>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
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
    };
    let raw: Raw = match serde_yaml::from_value(value) {
        Ok(raw) => raw,
        Err(_) => return bad(fallback, "entry is not a valid server entry"),
    };
    let Some(id) = raw.id.clone() else {
        return bad(fallback, "entry has no id");
    };
    if !valid_id(&id) {
        return bad(id, "id may only use a-z, 0-9 and -");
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
        (None, Some(_)) => Source::Stdio,
        (None, None) => Source::Invalid("entry has no url".into()),
    };
    Entry {
        id,
        name,
        auth,
        source,
        client_id: raw.client_id.filter(|id| !id.trim().is_empty()),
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
