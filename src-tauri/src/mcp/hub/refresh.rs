// SPDX-License-Identifier: MIT
//! Refreshing an OAuth login: one POST to the token endpoint, with the retries a flaky server
//! earns. Only `invalid_grant` means the person must log in again; a network failure or a 5xx is
//! retried up to three times with backoff, then reported as a plain error. Nothing here returns
//! or logs a token, a response body or a URL.
use super::credentials::{CredentialKind, StoredCredential};
use serde_json::Value;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// A token this close to its end counts as expired.
pub(super) const NEAR_EXPIRY_SECS: u64 = 60;
const RETRIES: u32 = 3;
const BACKOFF: Duration = Duration::from_millis(if cfg!(test) { 5 } else { 500 });
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const BODY_LIMIT: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RefreshError {
    /// The server refused the refresh token (or there is none): log in again.
    LoginRequired,
    /// The server could not be reached or answered badly.
    Failed,
}

pub(super) fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Whether `credential` is expired or within [`NEAR_EXPIRY_SECS`] of it. No `expires_at` means
/// the server did not say, so it is trusted until it rejects the token.
pub(super) fn near_expiry(credential: &StoredCredential) -> bool {
    ends_soon(credential.expires_at)
}

/// Whether a token that ends at `expires_at` (Unix seconds) is expired or within
/// [`NEAR_EXPIRY_SECS`] of it; `None` never does.
pub(super) fn ends_soon(expires_at: Option<u64>) -> bool {
    expires_at.is_some_and(|at| at <= now_secs() + NEAR_EXPIRY_SECS)
}

/// A credential from an OAuth token response (`access_token`, `refresh_token?`, `expires_in?`).
/// A refresh answer without a new refresh token keeps `previous`'s.
pub(super) fn from_token_response(
    body: &Value,
    previous: Option<&StoredCredential>,
    client_id: Option<String>,
    token_endpoint: Option<String>,
) -> Option<StoredCredential> {
    let access_token = body.get("access_token")?.as_str()?.to_string();
    if access_token.is_empty() {
        return None;
    }
    let refresh_token = body
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .or_else(|| previous.and_then(|p| p.refresh_token.clone()));
    let expires_at = body
        .get("expires_in")
        .and_then(Value::as_u64)
        .map(|secs| now_secs() + secs);
    Some(StoredCredential {
        kind: CredentialKind::Oauth,
        access_token,
        refresh_token,
        expires_at,
        client_id,
        token_endpoint,
    })
}

/// Exchanges the refresh token of `credential` for a new credential. `resource` is the server's
/// URL (RFC 8707).
pub(super) async fn refresh(
    credential: &StoredCredential,
    resource: &str,
) -> Result<StoredCredential, RefreshError> {
    let (Some(refresh_token), Some(endpoint), Some(client_id)) = (
        credential.refresh_token.as_deref(),
        credential.token_endpoint.as_deref(),
        credential.client_id.as_deref(),
    ) else {
        return Err(RefreshError::LoginRequired);
    };
    if super::list::check_url(endpoint).is_err() {
        return Err(RefreshError::Failed);
    }
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "refresh_token")
        .append_pair("refresh_token", refresh_token)
        .append_pair("client_id", client_id)
        .append_pair("resource", resource)
        .finish();
    let client = reqwest_mcp::Client::builder()
        .redirect(reqwest_mcp::redirect::Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| RefreshError::Failed)?;
    for attempt in 0..=RETRIES {
        if attempt > 0 {
            tokio::time::sleep(BACKOFF * 2u32.pow(attempt - 1)).await;
        }
        match once(&client, endpoint, &body).await {
            Attempt::Done(body) => {
                return from_token_response(
                    &body,
                    Some(credential),
                    credential.client_id.clone(),
                    credential.token_endpoint.clone(),
                )
                .ok_or(RefreshError::Failed)
            }
            Attempt::Final(error) => return Err(error),
            Attempt::Retry => {}
        }
    }
    Err(RefreshError::Failed)
}

enum Attempt {
    Done(Value),
    Final(RefreshError),
    Retry,
}

async fn once(client: &reqwest_mcp::Client, endpoint: &str, body: &str) -> Attempt {
    let sent = client
        .post(endpoint)
        .header("content-type", "application/x-www-form-urlencoded")
        .header("accept", "application/json")
        .body(body.to_string())
        .send()
        .await;
    let Ok(response) = sent else {
        return Attempt::Retry;
    };
    let status = response.status();
    if status.is_server_error() || status.as_u16() == 429 {
        return Attempt::Retry;
    }
    let Ok(bytes) = response.bytes().await else {
        return Attempt::Retry;
    };
    if bytes.len() > BODY_LIMIT {
        return Attempt::Final(RefreshError::Failed);
    }
    let parsed: Option<Value> = serde_json::from_slice(&bytes).ok();
    if status.is_success() {
        return match parsed {
            Some(value) => Attempt::Done(value),
            None => Attempt::Final(RefreshError::Failed),
        };
    }
    let invalid_grant = parsed
        .as_ref()
        .and_then(|v| v.get("error"))
        .and_then(Value::as_str)
        == Some("invalid_grant");
    Attempt::Final(if invalid_grant {
        RefreshError::LoginRequired
    } else {
        RefreshError::Failed
    })
}
