// SPDX-License-Identifier: MIT
use super::*;
use crate::commands::credential_store::FakeStore;
use crate::mcp::local_mcp_relay::http_fixture::{
    Fixture, AUTH_CODE, DYNAMIC_CLIENT_ID, REFRESH_INVALID_GRANT, REFRESH_SERVER_ERROR, SENTINEL,
};
use std::sync::atomic::Ordering::SeqCst;

fn infos(text: &str) -> Vec<(String, Source)> {
    list::parse(text)
        .unwrap()
        .into_iter()
        .map(|e| (e.id, e.source))
        .collect()
}

fn reason(source: &Source) -> &str {
    match source {
        Source::Invalid(reason) => reason,
        _ => "",
    }
}

#[test]
fn loader_reads_a_valid_list() {
    let entries = list::parse(
        "servers:\n  - id: linear\n    url: https://mcp.example.com/mcp\n    name: Linear\n    auth: oauth\n  - id: local-dev\n    url: http://localhost:8080/mcp\n",
    )
    .unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].name, "Linear");
    assert_eq!(entries[0].auth, AuthKind::Oauth);
    assert_eq!(entries[1].name, "local-dev");
    assert_eq!(entries[1].auth, AuthKind::None);
    assert!(entries.iter().all(|e| matches!(e.source, Source::Http { .. })));
}

#[test]
fn loader_keeps_a_good_entry_beside_a_bad_one() {
    let got = infos("servers:\n  - id: Bad_ID\n    url: https://a.example.com\n  - id: good\n    url: https://b.example.com\n");
    assert!(reason(&got[0].1).contains("a-z"));
    assert!(matches!(got[1].1, Source::Http { .. }));
}

#[test]
fn loader_reports_an_id_collision_and_keeps_the_first() {
    let got = infos("servers:\n  - id: a\n    url: https://one.example.com\n  - id: a\n    url: https://two.example.com\n");
    assert!(matches!(got[0].1, Source::Http { .. }));
    assert!(reason(&got[1].1).contains("already used"));
}

#[test]
fn loader_refuses_the_codesense_id() {
    let got = infos("servers:\n  - id: codesense\n    url: https://a.example.com\n");
    assert!(reason(&got[0].1).contains("reserved"));
}

#[test]
fn loader_refuses_http_unless_localhost() {
    let got = infos("servers:\n  - id: a\n    url: http://example.com/mcp\n  - id: b\n    url: http://127.0.0.1:9/mcp\n");
    assert!(reason(&got[0].1).contains("https"));
    assert!(matches!(got[1].1, Source::Http { .. }));
}

#[tokio::test]
async fn stdio_entries_parse_and_report_the_later_slice() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mcp-servers.yml");
    std::fs::write(&file, "servers:\n  - id: fs\n    command: npx\n    args: [x]\n").unwrap();
    let hub = Hub::new(file, HubCredentials::new(Arc::new(FakeStore::default())));
    let info = hub.status("fs").await.unwrap();
    assert_eq!(
        info.status.to_string(),
        "Error: stdio comes in a later slice"
    );
}

fn hub_for(url: &str, auth: &str, store: Arc<FakeStore>) -> (tempfile::TempDir, Hub) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mcp-servers.yml");
    std::fs::write(
        &file,
        format!("servers:\n  - id: up\n    url: {url}\n    auth: {auth}\n"),
    )
    .unwrap();
    (dir, Hub::new(file, HubCredentials::new(store)))
}

async fn store_token(store: &Arc<FakeStore>, token: &str) {
    HubCredentials::new(store.clone())
        .write(
            "up",
            &StoredCredential {
                kind: CredentialKind::Bearer,
                access_token: token.into(),
                refresh_token: None,
                expires_at: None,
                client_id: None,
                token_endpoint: None,
            },
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn no_credential_needs_login() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    let (_dir, hub) = hub_for(&fixture.url, "bearer", store);
    assert_eq!(hub.status("up").await.unwrap().status, Status::NeedsLogin);
    assert_eq!(fixture.initializes.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_credential_and_a_live_server_connect_and_count_tools() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    store_token(&store, SENTINEL).await;
    let (_dir, hub) = hub_for(&fixture.url, "bearer", store);
    let info = hub.status("up").await.unwrap();
    assert_eq!(info.status.to_string(), "Connected · 4 tools");
    // One connection per server: asking again does not initialize again.
    hub.status("up").await.unwrap();
    hub.connection("up").await.unwrap();
    assert_eq!(fixture.initializes.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_server_that_returns_401_needs_login() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    store_token(&store, "wrong-token").await;
    let (_dir, hub) = hub_for(&fixture.url, "bearer", store);
    assert_eq!(hub.status("up").await.unwrap().status, Status::NeedsLogin);
}

#[tokio::test]
async fn a_server_that_is_down_is_an_error() {
    let store = Arc::new(FakeStore::default());
    let (_dir, hub) = hub_for("http://127.0.0.1:1/mcp", "none", store);
    let status = hub.status("up").await.unwrap().status;
    assert!(matches!(&status, Status::Error(_)), "{status:?}");
    assert!(status.to_string().starts_with("Error: "));
}

#[tokio::test]
async fn the_list_reloads_when_the_file_changes() {
    let store = Arc::new(FakeStore::default());
    let (dir, hub) = hub_for("http://127.0.0.1:1/mcp", "none", store);
    assert_eq!(hub.servers().await.unwrap().len(), 1);
    std::fs::write(
        dir.path().join("mcp-servers.yml"),
        "servers:\n  - id: up\n    url: http://127.0.0.1:1/mcp\n  - id: two\n    url: http://127.0.0.1:1/mcp\n",
    )
    .unwrap();
    assert_eq!(hub.servers().await.unwrap().len(), 2);
}

#[tokio::test]
async fn a_token_never_shows_in_status_output_or_a_debug_print() {
    let secret = "hubtest-secret-value-0123456789";
    let store = Arc::new(FakeStore::default());
    store_token(&store, secret).await;
    let fixture = Fixture::start().await;
    let (_dir, hub) = hub_for(
        &format!("{}?api_key={secret}", fixture.url),
        "bearer",
        store.clone(),
    );
    let info = hub.status("up").await.unwrap();
    let shown = format!("{info:?} {} {:?}", info.status, info.url);
    assert!(!shown.contains(secret), "{shown}");
    let credential = hub.credentials().read("up").await.unwrap().unwrap();
    assert!(!format!("{credential:?}").contains(secret));
    let secret_value = Secret::new(secret);
    assert!(!format!("{secret_value:?} {secret_value}").contains(secret));
    let err = hub.connection("missing").await.err().unwrap();
    assert!(!format!("{err:?}").contains(secret));
}

#[test]
fn the_stored_value_is_json_with_a_kind() {
    let json = serde_json::to_value(StoredCredential {
        kind: CredentialKind::Oauth,
        access_token: "a".into(),
        refresh_token: Some("r".into()),
        expires_at: Some(5),
        client_id: None,
        token_endpoint: None,
    })
    .unwrap();
    assert_eq!(
        json,
        serde_json::json!({"kind":"oauth","access_token":"a","refresh_token":"r","expires_at":5})
    );
}

#[test]
fn the_codesense_tool_list_gains_only_the_three_hub_tools() {
    let names: Vec<String> = crate::mcp::handler::CodesenseHandler::served_tool_router()
        .list_all()
        .into_iter()
        .map(|t| t.name.to_string())
        .collect();
    let hub: Vec<&String> = names.iter().filter(|n| n.starts_with("mcp_")).collect();
    assert_eq!(hub.len(), 3, "{hub:?}");
    assert!(names.contains(&"mcp_login".to_string()));
    assert!(names.contains(&"mcp_list".to_string()));
    assert!(names.contains(&"mcp_status".to_string()));
    assert!(names.iter().all(|n| !n.contains('.')));
}

// ---- OAuth ----

fn oauth_hub(url: &str, client_id: Option<&str>, store: Arc<FakeStore>) -> (tempfile::TempDir, Hub) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mcp-servers.yml");
    let client = client_id
        .map(|id| format!("    client_id: {id}\n"))
        .unwrap_or_default();
    std::fs::write(
        &file,
        format!("servers:\n  - id: up\n    url: {url}\n    auth: oauth\n{client}"),
    )
    .unwrap();
    (dir, Hub::new(file, HubCredentials::new(store)))
}

type Seen = Arc<std::sync::Mutex<Option<String>>>;

/// The person's browser: notes the authorize URL, then follows the redirect with a code.
fn browser(seen: Seen, code: &'static str) -> impl FnOnce(String) -> bool {
    move |url| {
        *seen.lock().unwrap() = Some(url.clone());
        tokio::spawn(async move {
            let query: std::collections::HashMap<String, String> =
                url::Url::parse(&url).unwrap().query_pairs().into_owned().collect();
            let mut back = url::Url::parse(&query["redirect_uri"]).unwrap();
            back.query_pairs_mut()
                .append_pair("code", code)
                .append_pair("state", &query["state"]);
            let _ = reqwest::get(back).await;
        });
        true
    }
}

fn authorize_params(seen: &Seen) -> std::collections::HashMap<String, String> {
    let url = seen.lock().unwrap().clone().expect("the browser was opened");
    url::Url::parse(&url).unwrap().query_pairs().into_owned().collect()
}

async fn seed_oauth(
    store: &Arc<FakeStore>,
    fixture: &Fixture,
    access_token: &str,
    expires_at: Option<u64>,
) {
    HubCredentials::new(store.clone())
        .write(
            "up",
            &StoredCredential {
                kind: CredentialKind::Oauth,
                access_token: access_token.into(),
                refresh_token: Some("fixture-refresh-0".into()),
                expires_at,
                client_id: Some("seeded-client".into()),
                token_endpoint: Some(format!("{}/token", fixture.url.trim_end_matches("/mcp"))),
            },
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn login_registers_a_client_and_stores_the_credential() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    let (_dir, hub) = oauth_hub(&fixture.url, None, store.clone());
    assert_eq!(hub.status("up").await.unwrap().status, Status::NeedsLogin);
    let seen = Seen::default();
    let info = hub
        .login_with("up", browser(seen.clone(), AUTH_CODE))
        .await
        .unwrap();
    assert_eq!(info.status.to_string(), "Connected · 4 tools");
    assert_eq!(fixture.oauth.registrations.load(SeqCst), 1);
    let params = authorize_params(&seen);
    assert_eq!(params["code_challenge_method"], "S256");
    assert!(params.contains_key("code_challenge"));
    assert!(params["redirect_uri"].starts_with("http://127.0.0.1:"));
    let stored = hub.credentials().read("up").await.unwrap().unwrap();
    assert_eq!(stored.kind, CredentialKind::Oauth);
    assert_eq!(stored.access_token, SENTINEL);
    assert_eq!(stored.refresh_token.as_deref(), Some("fixture-refresh-1"));
    assert!(stored.expires_at.unwrap() > refresh::now_secs() + 3000);
    assert_eq!(stored.client_id.as_deref(), Some(DYNAMIC_CLIENT_ID));
    assert!(stored.token_endpoint.unwrap().ends_with("/token"));
}

#[tokio::test]
async fn login_uses_the_teams_own_client_id_first() {
    let fixture = Fixture::start().await;
    fixture.oauth.client_metadata.store(true, SeqCst);
    let store = Arc::new(FakeStore::default());
    let (_dir, hub) = oauth_hub(&fixture.url, Some("team-client"), store);
    let seen = Seen::default();
    hub.login_with("up", browser(seen.clone(), AUTH_CODE))
        .await
        .unwrap();
    assert_eq!(authorize_params(&seen)["client_id"], "team-client");
    assert_eq!(fixture.oauth.registrations.load(SeqCst), 0);
    let stored = hub.credentials().read("up").await.unwrap().unwrap();
    assert_eq!(stored.client_id.as_deref(), Some("team-client"));
}

#[tokio::test]
async fn login_registers_dynamically_even_when_the_server_advertises_client_metadata() {
    let fixture = Fixture::start().await;
    fixture.oauth.client_metadata.store(true, SeqCst);
    let store = Arc::new(FakeStore::default());
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    let seen = Seen::default();
    hub.login_with("up", browser(seen.clone(), AUTH_CODE))
        .await
        .unwrap();
    assert_eq!(authorize_params(&seen)["client_id"], DYNAMIC_CLIENT_ID);
    assert_eq!(fixture.oauth.registrations.load(SeqCst), 1);
}

#[tokio::test]
async fn a_refused_code_stores_nothing() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    let err = hub
        .login_with("up", browser(Seen::default(), "wrong-code"))
        .await
        .err()
        .unwrap();
    assert!(err.0.contains("did not accept the login"), "{err:?}");
    assert!(hub.credentials().read("up").await.unwrap().is_none());
}

#[tokio::test]
async fn login_needs_an_oauth_server_and_a_browser_that_opens() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    let (_dir, bearer) = hub_for(&fixture.url, "bearer", store.clone());
    assert!(bearer.login_with("up", |_| true).await.is_err());
    let (_dir2, hub) = oauth_hub(&fixture.url, None, store);
    assert!(hub.login_with("missing", |_| true).await.is_err());
    let err = hub.login_with("up", |_| false).await.err().unwrap();
    assert_eq!(err.0, "could not open the browser");
}

#[tokio::test]
async fn an_expired_token_is_refreshed_once_under_concurrent_calls() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, "expired-token", Some(1)).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    let statuses = futures_util::future::join_all((0..4).map(|_| hub.status("up"))).await;
    for info in statuses {
        assert_eq!(info.unwrap().status.to_string(), "Connected · 4 tools");
    }
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 1);
    let stored = hub.credentials().read("up").await.unwrap().unwrap();
    assert_eq!(stored.access_token, SENTINEL);
    assert_eq!(stored.refresh_token.as_deref(), Some("fixture-refresh-2"));
    assert_eq!(stored.client_id.as_deref(), Some("seeded-client"));
}

#[tokio::test]
async fn a_token_inside_the_last_minute_is_refreshed_and_one_outside_is_not() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, SENTINEL, Some(refresh::now_secs() + 600)).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store.clone());
    hub.status("up").await.unwrap();
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 0);
    seed_oauth(&store, &fixture, SENTINEL, Some(refresh::now_secs() + 30)).await;
    hub.status("up").await.unwrap();
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 1);
}

#[tokio::test]
async fn a_token_the_server_refuses_is_refreshed_and_the_call_tried_once_more() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, "revoked-token", None).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    let info = hub.status("up").await.unwrap();
    assert_eq!(info.status.to_string(), "Connected · 4 tools");
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 1);
}

#[tokio::test]
async fn invalid_grant_needs_login() {
    let fixture = Fixture::start().await;
    fixture.oauth.refresh_mode.store(REFRESH_INVALID_GRANT, SeqCst);
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, "expired-token", Some(1)).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    assert_eq!(hub.status("up").await.unwrap().status, Status::NeedsLogin);
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 1);
}

#[tokio::test]
async fn a_failing_token_server_is_retried_three_times_then_an_error() {
    let fixture = Fixture::start().await;
    fixture.oauth.refresh_mode.store(REFRESH_SERVER_ERROR, SeqCst);
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, "expired-token", Some(1)).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    let status = hub.status("up").await.unwrap().status;
    assert_eq!(status.to_string(), "Error: could not refresh the login");
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 4);
}

#[tokio::test]
async fn oauth_tokens_never_show_in_tool_output_or_a_debug_print() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, "expired-token-value", Some(1)).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    let shown = tools::status(&hub, "up").await.to_string();
    let seen = Seen::default();
    let logged_in = hub.login_with("up", browser(seen, AUTH_CODE)).await.unwrap();
    let credential = hub.credentials().read("up").await.unwrap().unwrap();
    let all = format!("{shown} {logged_in:?} {credential:?}");
    for secret in [SENTINEL, "expired-token-value", "fixture-refresh"] {
        assert!(!all.contains(secret), "{all}");
    }
    let failed = format!("{:?}", login::LoginError("the login was declined"));
    assert!(!failed.contains(SENTINEL));
}

// ---- Search, schema and call ----

fn agent() -> Caller {
    Caller::Agent {
        session: "test-session".into(),
    }
}

fn tile(grants: &[&str]) -> Caller {
    Caller::Tile {
        dashboard: "test-dashboard".into(),
        grants: grants.iter().map(|g| g.to_string()).collect(),
    }
}

async fn connected_hub(fixture: &Fixture) -> (tempfile::TempDir, Hub) {
    let store = Arc::new(FakeStore::default());
    store_token(&store, SENTINEL).await;
    hub_for(&fixture.url, "bearer", store)
}

fn text_of(result: &rmcp::model::CallToolResult) -> String {
    serde_json::to_value(&result.content).unwrap().to_string()
}

#[test]
fn a_hub_name_splits_on_the_first_dot_only() {
    assert_eq!(tools::split_name("up.safe"), Some(("up", "safe")));
    assert_eq!(tools::split_name("up.a.b"), Some(("up", "a.b")));
    assert_eq!(tools::split_name("mcp_list"), None);
    assert_eq!(tools::split_name(".safe"), None);
    assert_eq!(tools::split_name("up."), None);
}

#[test]
fn error_codes_are_stable() {
    let codes: Vec<&str> = [
        CallError::NotGranted,
        CallError::UnknownServer,
        CallError::NeedsLogin {
            server: "up".into(),
        },
        CallError::ToolRefused { reason: "r".into() },
        CallError::Upstream("u".into()),
        CallError::Timeout,
    ]
    .iter()
    .map(CallError::code)
    .collect();
    assert_eq!(
        codes,
        [
            "not-granted",
            "unknown-server",
            "needs-login",
            "tool-refused",
            "upstream",
            "timeout"
        ]
    );
}

#[tokio::test]
async fn search_finds_a_connected_tool_by_name_and_description_without_connecting() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let by = |term: &str| {
        let term = term.to_string();
        tools::search(&hub, move |name, description| {
            (name.contains(&term) || description.contains(&term)).then_some(1)
        })
    };
    // Nothing is connected yet, and a search does not connect.
    assert!(by("safe").is_empty());
    assert_eq!(fixture.initializes.load(SeqCst), 0);
    hub.status("up").await.unwrap();
    let hits = by("safe");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].name, "up.safe");
    assert_eq!(hits[0].server, "up");
    assert_eq!(hits[0].description, "authenticated fixture");
    let hits = by("authenticated fixture");
    assert_eq!(
        hits.iter().map(|h| h.name.as_str()).collect::<Vec<_>>(),
        ["up.safe"]
    );
    assert_eq!(fixture.initializes.load(SeqCst), 1);
}

#[tokio::test]
async fn schema_returns_a_hub_tools_input_schema() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let got = tools::schema(&hub, &agent(), "up.safe", "up", "safe").await;
    assert_eq!(got["name"], "up.safe");
    assert_eq!(got["server"], "up");
    assert_eq!(got["description"], "authenticated fixture");
    assert_eq!(got["inputSchema"], serde_json::json!({"type": "object"}));
    let missing = tools::schema(&hub, &agent(), "up.nope", "up", "nope").await;
    assert_eq!(missing["status"], "unknown");
}

#[tokio::test]
async fn an_agent_call_returns_the_servers_result() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let result = hub
        .call(&agent(), "up", "safe", serde_json::Map::new())
        .await
        .unwrap();
    assert!(text_of(&result).contains("authenticated:true"));
    assert_eq!(fixture.safe_calls.load(SeqCst), 1);
}

#[tokio::test]
async fn a_call_without_a_credential_needs_login() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = hub_for(&fixture.url, "bearer", Arc::new(FakeStore::default()));
    let err = hub
        .call(&agent(), "up", "safe", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(
        err,
        CallError::NeedsLogin {
            server: "up".into()
        }
    );
    assert_eq!(err.code(), "needs-login");
    assert_eq!(fixture.safe_calls.load(SeqCst), 0);
}

#[tokio::test]
async fn a_call_to_an_unknown_server_says_so() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let err = hub
        .call(&agent(), "missing", "safe", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "unknown-server");
    let err = hub.tools(&agent(), "missing").await.unwrap_err();
    assert_eq!(err.code(), "unknown-server");
}

#[tokio::test]
async fn a_tile_without_the_grant_is_not_granted_and_never_connects() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    for caller in [tile(&[]), tile(&["mcp:call:other"])] {
        let err = hub
            .call(&caller, "up", "safe", serde_json::Map::new())
            .await
            .unwrap_err();
        assert_eq!(err, CallError::NotGranted);
        assert_eq!(
            hub.tools(&caller, "up").await.unwrap_err(),
            CallError::NotGranted
        );
    }
    assert_eq!(fixture.initializes.load(SeqCst), 0);
}

#[tokio::test]
async fn a_tile_with_the_grant_is_refused_a_tool_that_is_not_read_only() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let grant = call::grant_for("up");
    let caller = tile(&[grant.as_str()]);
    let err = hub
        .call(&caller, "up", "expire", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "tool-refused");
    assert_eq!(fixture.expired_mutations.load(SeqCst), 0);
    // A tool the server does not list is refused to a tile too.
    let err = hub
        .call(&caller, "up", "block", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "tool-refused");
    assert_eq!(fixture.blocked.load(SeqCst), 0);
}

#[tokio::test]
async fn a_tile_with_the_grant_calls_a_read_only_tool() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let caller = tile(&["mcp:call:up"]);
    let result = hub
        .call(&caller, "up", "safe", serde_json::Map::new())
        .await
        .unwrap();
    assert!(text_of(&result).contains("authenticated:true"));
    let listed = hub.tools(&caller, "up").await.unwrap();
    assert_eq!(listed.len(), 4);
}

#[tokio::test]
async fn a_call_that_outlasts_the_timeout_times_out() {
    let fixture = Fixture::start().await;
    let (dir, hub) = connected_hub(&fixture).await;
    let hub = hub.with_call_timeout(std::time::Duration::from_millis(200));
    let started = std::time::Instant::now();
    // The fixture's `block` tool holds its answer until it is released.
    let err = hub
        .call(&agent(), "up", "block", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err, CallError::Timeout);
    assert!(started.elapsed() < std::time::Duration::from_secs(10));
    fixture.unblock.notify_waiters();
    drop(dir);
}

#[tokio::test]
async fn hub_tools_never_join_tools_list() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    hub.status("up").await.unwrap();
    assert!(!hub.connected_tools().is_empty());
    let names: Vec<String> = crate::mcp::handler::CodesenseHandler::served_tool_router()
        .list_all()
        .into_iter()
        .map(|t| t.name.to_string())
        .collect();
    assert!(names.iter().all(|n| !n.contains('.')), "{names:?}");
    assert!(!names.iter().any(|n| n == "safe" || n == "up.safe"));
}
