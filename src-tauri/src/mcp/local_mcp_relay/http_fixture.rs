// SPDX-License-Identifier: MIT
//! Controlled authenticated HTTP peer, shared by desktop and real-SSH relay proofs.
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
pub(crate) const SENTINEL: &str = "mcp3-desktop-http-fixture-only";
// Architecture: count a held peer until its handler/socket is actually retired.
struct ActivePeer(Arc<AtomicUsize>);
impl ActivePeer {
    fn new(count: Arc<AtomicUsize>) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(count)
    }
}
impl Drop for ActivePeer {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// What the fixture's OAuth endpoints do. The authorize step is the test's to play: it reads the
/// redirect and `state` off the authorize URL and calls the redirect itself.
#[derive(Default)]
pub(crate) struct OAuthFixture {
    pub(crate) registrations: AtomicUsize,
    pub(crate) code_exchanges: AtomicUsize,
    /// Refresh-token requests the token endpoint has taken.
    pub(crate) refreshes: AtomicUsize,
    /// One of `REFRESH_OK`, `REFRESH_INVALID_GRANT`, `REFRESH_SERVER_ERROR`.
    pub(crate) refresh_mode: AtomicUsize,
    /// Advertise `client_id_metadata_document_supported`.
    pub(crate) client_metadata: AtomicBool,
}
pub(crate) const REFRESH_OK: usize = 0;
pub(crate) const REFRESH_INVALID_GRANT: usize = 1;
pub(crate) const REFRESH_SERVER_ERROR: usize = 2;
pub(crate) const AUTH_CODE: &str = "fixture-code";
pub(crate) const DYNAMIC_CLIENT_ID: &str = "fixture-dynamic-client";

pub(crate) struct Fixture {
    pub(crate) oauth: Arc<OAuthFixture>,
    pub(crate) url: String,
    pub(crate) initializes: Arc<AtomicUsize>,
    pub(crate) initialized: Arc<AtomicUsize>,
    pub(crate) expired_mutations: Arc<AtomicUsize>,
    pub(crate) lost_mutations: Arc<AtomicUsize>,
    pub(crate) blocked: Arc<AtomicUsize>,
    pub(crate) active_headers: Arc<AtomicUsize>,
    pub(crate) active_sse: Arc<AtomicUsize>,
    pub(crate) safe_calls: Arc<AtomicUsize>,
    /// `tools/list` requests the server answered.
    pub(crate) tool_lists: Arc<AtomicUsize>,
    /// Session GETs, and those that resume a stream with Last-Event-ID.
    pub(crate) gets: Arc<AtomicUsize>,
    pub(crate) resumes: Arc<AtomicUsize>,
    pub(crate) unblock: Arc<tokio::sync::Notify>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Fixture {
    pub(crate) async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let initializes = Arc::new(AtomicUsize::new(0));
        let initialized = Arc::new(AtomicUsize::new(0));
        let ready = initialized.clone();
        let expired = Arc::new(AtomicUsize::new(0));
        let lost = Arc::new(AtomicUsize::new(0));
        let blocked = Arc::new(AtomicUsize::new(0));
        let active_headers = Arc::new(AtomicUsize::new(0));
        let waiting = active_headers.clone();
        let active_sse = Arc::new(AtomicUsize::new(0));
        let active = active_sse.clone();
        let safe_calls = Arc::new(AtomicUsize::new(0));
        let tool_lists = Arc::new(AtomicUsize::new(0));
        let lists = tool_lists.clone();
        let unblock = Arc::new(tokio::sync::Notify::new());
        let gets = Arc::new(AtomicUsize::new(0));
        let resumes = Arc::new(AtomicUsize::new(0));
        let streams = (gets.clone(), resumes.clone());
        let (b, s, u) = (blocked.clone(), safe_calls.clone(), unblock.clone());
        let (i, e, l) = (initializes.clone(), expired.clone(), lost.clone());
        let oauth = Arc::new(OAuthFixture::default());
        let oauth_task = oauth.clone();
        let task = tokio::spawn(async move {
            let mut peers = tokio::task::JoinSet::new();
            loop {
                tokio::select! {
                    accepted=listener.accept()=>{
                        let Ok((socket,_))=accepted else{break;};
                        let (i,e,l)=(i.clone(),e.clone(),l.clone());
                        let ready=ready.clone();
                        let active=active.clone();
                        let waiting=waiting.clone();
                    let (b,s,u)=(b.clone(),s.clone(),u.clone());
                        let streams=(streams.0.clone(),streams.1.clone());
                        let oauth=oauth_task.clone();
                        let lists=lists.clone();
                        peers.spawn(async move{let _=handle(socket,i,e,l,b,s,u,ready,active,waiting,streams,oauth,lists).await;});
                    }
                    _=peers.join_next(),if !peers.is_empty()=>{}
                }
            }
        });
        Self {
            oauth,
            url,
            initializes,
            initialized,
            expired_mutations: expired,
            lost_mutations: lost,
            blocked,
            safe_calls,
            tool_lists,
            gets,
            resumes,
            active_sse,
            active_headers,
            unblock,
            task,
        }
    }
    pub(crate) fn configuration(&self) -> Value {
        json!({"mcpServers":{"desktop-http":{"type":"http","url":self.url,"env_http_headers":{"x-fixture-auth":"MCP_HTTP_FIXTURE_TOKEN"}}}})
    }
}
async fn reply(
    socket: &mut tokio::net::TcpStream,
    status: u16,
    body: Value,
    session: bool,
) -> std::io::Result<()> {
    let body = serde_json::to_vec(&body)?;
    let session = if session {
        "mcp-session-id: fixture-session\r\n"
    } else {
        ""
    };
    socket.write_all(format!("HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\n{session}Content-Length: {}\r\nConnection: close\r\n\r\n",body.len()).as_bytes()).await?;
    socket.write_all(&body).await
}
async fn handle(
    socket: tokio::net::TcpStream,
    initializes: Arc<AtomicUsize>,
    expired: Arc<AtomicUsize>,
    lost: Arc<AtomicUsize>,
    blocked: Arc<AtomicUsize>,
    safe_calls: Arc<AtomicUsize>,
    unblock: Arc<tokio::sync::Notify>,
    initialized: Arc<AtomicUsize>,
    active_sse: Arc<AtomicUsize>,
    active_headers: Arc<AtomicUsize>,
    (gets, resumes): (Arc<AtomicUsize>, Arc<AtomicUsize>),
    oauth: Arc<OAuthFixture>,
    tool_lists: Arc<AtomicUsize>,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(socket);
    let mut first = String::new();
    reader.read_line(&mut first).await?;
    let method = first.split_whitespace().next().unwrap_or("").to_string();
    let path = first.split_whitespace().nth(1).unwrap_or("").to_string();
    let mut host = String::new();
    let mut length = 0usize;
    let mut auth = false;
    let mut session = false;
    let mut resume = false;
    let mut total = 0;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).await?;
        total += line.len();
        if total > 65536 {
            return Err(std::io::Error::other("fixture header limit"));
        }
        if line == "\r\n" || line == "\n" || line.is_empty() {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            match key.to_ascii_lowercase().as_str() {
                "host" => host = value.trim().to_string(),
                "content-length" => length = value.trim().parse().unwrap_or(usize::MAX),
                "x-fixture-auth" => auth |= value.trim() == SENTINEL,
                "authorization" => auth |= value.trim() == format!("Bearer {SENTINEL}"),
                "mcp-session-id" => session = value.trim() == "fixture-session",
                "last-event-id" => resume = true,
                _ => {}
            }
        }
    }
    if path.starts_with("/.well-known/")
        || path == "/register"
        || path == "/token"
    {
        return oauth_route(&mut reader, &method, &path, &host, length, &oauth).await;
    }
    if !auth {
        return reply(
            reader.get_mut(),
            401,
            json!({"error":"authentication required"}),
            false,
        )
        .await;
    }
    if method == "GET" {
        if !session {
            return reply(reader.get_mut(), 404, json!({}), false).await;
        }
        gets.fetch_add(1, Ordering::SeqCst);
        if resume {
            resumes.fetch_add(1, Ordering::SeqCst);
        }
        reader.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: ready\n\n").await?;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            reader.get_mut().write_all(b": alive\n\n").await?;
        }
    }
    if method == "DELETE" {
        return reply(reader.get_mut(), 200, json!({}), false).await;
    }
    if length > 1024 * 1024 {
        return Err(std::io::Error::other("fixture body limit"));
    }
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).await?;
    let message: Value = serde_json::from_slice(&bytes)?;
    let id = message.get("id").cloned();
    let operation = message.get("method").and_then(Value::as_str).unwrap_or("");
    if operation == "initialize" {
        initializes.fetch_add(1, Ordering::SeqCst);
        return reply(reader.get_mut(),200,json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{},"resources":{},"prompts":{}},"serverInfo":{"name":"desktop-http","version":"1"}}}),true).await;
    }
    if !session {
        return reply(reader.get_mut(), 404, json!({}), false).await;
    }
    if id.is_none() {
        if operation == "notifications/initialized" {
            initialized.fetch_add(1, Ordering::SeqCst);
        }
        return reply(reader.get_mut(), 202, json!({}), false).await;
    }
    let result = match operation {
        "tools/list" => {
            tool_lists.fetch_add(1, Ordering::SeqCst);
            json!({"tools":[{"name":"safe","description":"authenticated fixture","annotations":{"readOnlyHint":true},"inputSchema":{"type":"object"}},{"name":"expire","inputSchema":{"type":"object"}},{"name":"lost","inputSchema":{"type":"object"}},{"name":"oversized","inputSchema":{"type":"object"}}]})
        }
        "prompts/list" => {
            json!({"prompts":[{"name":"fixture-prompt","description":"local authenticated prompt"}]})
        }
        "prompts/get" => {
            json!({"messages":[{"role":"user","content":{"type":"text","text":"authenticated prompt"}}]})
        }
        "resources/list" => {
            json!({"resources":[{"uri":"fixture://resource","name":"fixture-resource"}]})
        }
        "resources/read" => {
            json!({"contents":[{"uri":"fixture://resource","text":"authenticated resource"}]})
        }
        "tools/call" => match message
            .pointer("/params/name")
            .and_then(Value::as_str)
            .unwrap_or("")
        {
            "accepted" => {
                blocked.fetch_add(1, Ordering::SeqCst);
                reader.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: accepted\n\n").await?;
                let _active = ActivePeer::new(active_sse);
                // Observe actual peer EOF: a task/socket stays counted until retirement.
                let mut byte = [0];
                tokio::select! { _=unblock.notified()=>{}, _=reader.read(&mut byte)=>{} }
                return Ok(());
            }
            // An SSE answer that closes before its response, asking for a resume in 10 ms.
            "sse-retry" => {
                blocked.fetch_add(1, Ordering::SeqCst);
                return reader.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nid: 7\nretry: 10\n: pending\n\n").await;
            }
            // An SSE event over the relay's 1 MiB limit, after a resumable event id.
            "sse-oversized" => {
                blocked.fetch_add(1, Ordering::SeqCst);
                let event = format!("id: 7\ndata: {}\n\n", "X".repeat(1024 * 1024 + 16));
                reader.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").await?;
                return reader.get_mut().write_all(event.as_bytes()).await;
            }
            "unauthenticated" => return reply(reader.get_mut(), 401, json!({}), false).await,
            "block" => {
                blocked.fetch_add(1, Ordering::SeqCst);
                let _active = ActivePeer::new(active_headers);
                let mut byte = [0];
                tokio::select! { _=unblock.notified()=>{}, _=reader.read(&mut byte)=>return Ok(()) }
                json!({"content":[{"type":"text","text":"released"}]})
            }
            "safe" => {
                safe_calls.fetch_add(1, Ordering::SeqCst);
                json!({"content":[{"type":"text","text":"authenticated:true"}]})
            }
            "expire" => {
                expired.fetch_add(1, Ordering::SeqCst);
                return reply(reader.get_mut(), 404, json!({}), false).await;
            }
            "lost" => {
                lost.fetch_add(1, Ordering::SeqCst);
                return Ok(());
            }
            "oversized" => json!({"content":[{"type":"text","text":"X".repeat(1024*1024+16)}]}),
            _ => json!({"content":[{"type":"text","text":"authenticated:true"}]}),
        },
        _ => json!({}),
    };
    reply(
        reader.get_mut(),
        200,
        json!({"jsonrpc":"2.0","id":id,"result":result}),
        false,
    )
    .await
}

/// Minimal OAuth endpoints: authorization-server metadata, dynamic registration, and a token
/// endpoint for the authorization-code and refresh grants. Every successful token answer carries
/// the access token the MCP side of the fixture accepts.
async fn oauth_route(
    reader: &mut BufReader<tokio::net::TcpStream>,
    method: &str,
    path: &str,
    host: &str,
    length: usize,
    oauth: &OAuthFixture,
) -> std::io::Result<()> {
    if path.starts_with("/.well-known/oauth-authorization-server") {
        let base = format!("http://{host}");
        let metadata = json!({
            "issuer": base,
            "authorization_endpoint": format!("{base}/authorize"),
            "token_endpoint": format!("{base}/token"),
            "registration_endpoint": format!("{base}/register"),
            "response_types_supported": ["code"],
            "code_challenge_methods_supported": ["S256"],
            "client_id_metadata_document_supported": oauth.client_metadata.load(Ordering::SeqCst),
        });
        return reply(reader.get_mut(), 200, metadata, false).await;
    }
    if method != "POST" || !(path == "/register" || path == "/token") || length > 64 * 1024 {
        return reply(reader.get_mut(), 404, json!({}), false).await;
    }
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes).await?;
    if path == "/register" {
        oauth.registrations.fetch_add(1, Ordering::SeqCst);
        let body: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        let answer = json!({"client_id": DYNAMIC_CLIENT_ID, "redirect_uris": body["redirect_uris"]});
        return reply(reader.get_mut(), 201, answer, false).await;
    }
    let form: std::collections::HashMap<String, String> =
        url::form_urlencoded::parse(&bytes).into_owned().collect();
    let granted = |refresh: &str| {
        json!({"access_token": SENTINEL, "token_type": "Bearer", "expires_in": 3600, "refresh_token": refresh})
    };
    match form.get("grant_type").map(String::as_str) {
        Some("authorization_code") => {
            oauth.code_exchanges.fetch_add(1, Ordering::SeqCst);
            let proven = form.get("code_verifier").is_some_and(|v| !v.is_empty());
            if proven && form.get("code").map(String::as_str) == Some(AUTH_CODE) {
                reply(reader.get_mut(), 200, granted("fixture-refresh-1"), false).await
            } else {
                reply(reader.get_mut(), 400, json!({"error": "invalid_grant"}), false).await
            }
        }
        Some("refresh_token") => {
            oauth.refreshes.fetch_add(1, Ordering::SeqCst);
            // Long enough that concurrent callers overlap on it.
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            match oauth.refresh_mode.load(Ordering::SeqCst) {
                REFRESH_INVALID_GRANT => {
                    reply(reader.get_mut(), 400, json!({"error": "invalid_grant"}), false).await
                }
                REFRESH_SERVER_ERROR => reply(reader.get_mut(), 503, json!({}), false).await,
                _ => reply(reader.get_mut(), 200, granted("fixture-refresh-2"), false).await,
            }
        }
        _ => reply(reader.get_mut(), 400, json!({"error": "unsupported_grant_type"}), false).await,
    }
}
