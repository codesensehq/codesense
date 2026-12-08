// SPDX-License-Identifier: MIT
//! The OAuth login: authorization code with PKCE, through rmcp's `AuthorizationManager`. The
//! system browser opens the authorize URL; the server redirects back to a one-shot listener on
//! 127.0.0.1 (an ephemeral port); the code is exchanged and the token comes back as a
//! [`StoredCredential`]. The client id is the team's own (`client_id` in the entry), else a
//! dynamic registration. Failure reasons are fixed words: a server's own text could carry a secret.
use super::credentials::StoredCredential;
use super::refresh::from_token_response;
use rmcp::transport::auth::{AuthorizationSession, OAuthClientConfig};
use rmcp::transport::AuthorizationManager;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const REQUEST_HEAD_LIMIT: usize = 8 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LoginError(pub(crate) &'static str);

/// Logs in to the server at `url`. `open` is handed the authorize URL and shows it to the
/// person (the system browser); it returns `false` when it could not.
pub(super) async fn login(
    url: &str,
    client_id: Option<&str>,
    open: impl FnOnce(String) -> bool,
) -> Result<StoredCredential, LoginError> {
    let mut manager = AuthorizationManager::new(url)
        .await
        .map_err(|_| LoginError("could not start the login"))?;
    let metadata = manager
        .discover_metadata()
        .await
        .map_err(|_| LoginError("the server does not offer a login"))?;
    manager.set_metadata(metadata.clone());

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| LoginError("could not listen for the login to finish"))?;
    let port = listener
        .local_addr()
        .map_err(|_| LoginError("could not listen for the login to finish"))?
        .port();
    let redirect = format!("http://127.0.0.1:{port}/callback");

    let scopes = manager.select_scopes(None, &[]);
    let scope_refs: Vec<&str> = scopes.iter().map(String::as_str).collect();
    let session = match client_id {
        Some(id) => {
            manager
                .configure_client(OAuthClientConfig::new(id, &redirect).with_scopes(scopes.clone()))
                .map_err(|_| LoginError("the configured client id was refused"))?;
            let auth_url = manager
                .get_authorization_url(&scope_refs)
                .await
                .map_err(|_| LoginError("the server refused the login request"))?;
            AuthorizationSession::for_scope_upgrade(manager, auth_url, &redirect)
        }
        None => AuthorizationSession::new(
            manager,
            &scope_refs,
            &redirect,
            Some("CodeSense"),
            // TODO: a Client ID Metadata Document needs a hosted URL; pass it here, so a server
            // that advertises support for one is logged in to without a registration.
            None,
        )
        .await
        .map_err(|_| LoginError("the server did not accept CodeSense as a client"))?,
    };

    let auth_url = session.get_authorization_url().to_string();
    if super::list::check_url(&auth_url).is_err() {
        return Err(LoginError("the server's login address is not https"));
    }
    if !open(auth_url) {
        return Err(LoginError("could not open the browser"));
    }
    let callback = tokio::time::timeout(LOGIN_TIMEOUT, wait_for_callback(&listener, port))
        .await
        .map_err(|_| LoginError("the login was not finished in time"))??;
    let token = session
        .handle_callback_url(&callback)
        .await
        .map_err(|_| LoginError("the server did not accept the login"))?;
    let body = serde_json::to_value(&token).map_err(|_| LoginError("unreadable login answer"))?;
    let (client_id, _) = session
        .get_credentials()
        .await
        .map_err(|_| LoginError("unreadable login answer"))?;
    from_token_response(&body, None, Some(client_id), Some(metadata.token_endpoint))
        .ok_or(LoginError("the server sent no access token"))
}

/// The first `/callback` request that carries `code` and `state`, as a full URL. Other requests
/// (a favicon, a probe) are answered and ignored; an `error` answer ends the login.
async fn wait_for_callback(
    listener: &tokio::net::TcpListener,
    port: u16,
) -> Result<String, LoginError> {
    loop {
        let Ok((mut socket, _)) = listener.accept().await else {
            return Err(LoginError("could not listen for the login to finish"));
        };
        let head = match tokio::time::timeout(REQUEST_TIMEOUT, read_head(&mut socket)).await {
            Ok(Some(head)) => head,
            _ => continue,
        };
        let target = head
            .lines()
            .next()
            .and_then(|line| line.strip_prefix("GET "))
            .and_then(|rest| rest.split_whitespace().next())
            .unwrap_or("")
            .to_string();
        let Ok(parsed) = url::Url::parse(&format!("http://127.0.0.1:{port}{target}")) else {
            respond(&mut socket, 400, "Bad request.").await;
            continue;
        };
        if parsed.path() != "/callback" {
            respond(&mut socket, 404, "Not found.").await;
            continue;
        }
        let has = |key: &str| parsed.query_pairs().any(|(k, _)| k == key);
        if has("error") {
            respond(&mut socket, 200, "The login was declined. You can close this tab.").await;
            return Err(LoginError("the login was declined"));
        }
        if has("code") && has("state") {
            respond(&mut socket, 200, "You are logged in. You can close this tab.").await;
            return Ok(parsed.to_string());
        }
        respond(&mut socket, 400, "Bad request.").await;
    }
}

async fn read_head(socket: &mut tokio::net::TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut chunk = [0u8; 1024];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") && head.len() < REQUEST_HEAD_LIMIT {
        let n = socket.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        head.extend_from_slice(&chunk[..n]);
    }
    String::from_utf8(head).ok()
}

async fn respond(socket: &mut tokio::net::TcpStream, status: u16, text: &str) {
    let body = format!("<!doctype html><title>CodeSense</title><p>{text}</p>");
    let _ = socket
        .write_all(
            format!(
                "HTTP/1.1 {status} OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await;
}
