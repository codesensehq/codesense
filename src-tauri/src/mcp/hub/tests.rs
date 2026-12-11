// SPDX-License-Identifier: MIT
use super::*;
use crate::commands::credential_store::{CredentialError, CredentialStore, FakeStore};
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
    assert!(entries
        .iter()
        .all(|e| matches!(e.source, Source::Http { .. })));
}

#[test]
fn loader_keeps_a_good_entry_beside_a_bad_one() {
    let got = infos("servers:\n  - id: Bad_ID\n    url: https://a.example.com\n  - id: good\n    url: https://b.example.com\n");
    assert!(reason(&got[0].1).contains("a-z"));
    assert!(matches!(got[1].1, Source::Http { .. }));
}

#[test]
fn loader_ids_follow_the_mcp_call_grammar() {
    let long = "a".repeat(65);
    let got = infos(&format!(
        "servers:\n  - id: my_server\n    url: https://a.example.com\n  - id: -lead\n    url: https://b.example.com\n  - id: {long}\n    url: https://c.example.com\n"
    ));
    assert!(matches!(got[0].1, Source::Http { .. }));
    assert!(reason(&got[1].1).contains("must start with"));
    assert!(reason(&got[2].1).contains("at most 64"));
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

#[test]
fn loader_reads_a_command_entry() {
    let entries = list::parse(
        "servers:\n  - id: files\n    command: /usr/local/bin/files-mcp\n    args: [--root, /srv/my data]\n    env: { GITHUB_TOKEN: \"$GITHUB_TOKEN\", LOG_LEVEL: info }\n    cwd: /srv\n    read_tools: [lookup]\n",
    )
    .unwrap();
    let command = entries[0].command().unwrap();
    assert_eq!(
        command.line(),
        "/usr/local/bin/files-mcp --root '/srv/my data'"
    );
    assert_eq!(command.env_names(), ["GITHUB_TOKEN", "LOG_LEVEL"]);
    assert!(command.env.contains(&(
        "GITHUB_TOKEN".to_string(),
        list::EnvValue::Ref("GITHUB_TOKEN".into())
    )));
    assert_eq!(command.cwd.as_deref(), Some("/srv"));
    assert_eq!(entries[0].read_tools, ["lookup"]);
    assert_eq!(entries[0].auth, AuthKind::None);
}

#[test]
fn loader_refuses_a_secret_written_into_the_file() {
    let got = infos("servers:\n  - id: a\n    command: x\n    env: { API_KEY: fixture-not-a-real-key }\n  - id: b\n    command: x\n    env: { API_KEY: \"$API_KEY\" }\n");
    assert!(reason(&got[0].1).contains("looks like a secret"));
    assert!(!reason(&got[0].1).contains("fixture-not-a-real-key"));
    assert!(matches!(got[1].1, Source::Stdio(_)));
}

#[test]
fn loader_refuses_a_bad_command_entry() {
    let got = infos("servers:\n  - id: a\n    command: x\n    auth: bearer\n  - id: b\n    command: x\n    cwd: relative/dir\n  - id: c\n    command: x\n    url: https://a.example.com\n  - id: d\n    command: x\n    env: { A: \"$not valid\" }\n");
    assert!(reason(&got[0].1).contains("logs in on its own"));
    assert!(reason(&got[1].1).contains("absolute"));
    assert!(reason(&got[2].1).contains("both url and command"));
    assert!(reason(&got[3].1).contains("reference"));
}

#[tokio::test]
async fn the_approval_row_shows_the_folder_and_the_variables_as_written() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mcp-servers.yml");
    std::fs::write(
        &file,
        "servers:\n  - id: files\n    command: /usr/local/bin/files-mcp\n    cwd: /srv\n    env: { GITHUB_TOKEN: \"$GITHUB_TOKEN\", LOG_LEVEL: info }\n",
    )
    .unwrap();
    let hub = Hub::new(file, HubCredentials::new(Arc::new(FakeStore::default())));
    let row = tools::status(&hub, "files").await;
    assert_eq!(row["result"]["status"], "Needs approval");
    assert_eq!(row["result"]["cwd"], "/srv");
    assert_eq!(
        row["result"]["env_as_written"],
        serde_json::json!(["GITHUB_TOKEN=$GITHUB_TOKEN", "LOG_LEVEL=info"])
    );
    assert_eq!(
        row["result"]["env"],
        serde_json::json!(["GITHUB_TOKEN", "LOG_LEVEL"])
    );
}

#[test]
fn a_command_digest_changes_with_what_runs() {
    let digest = |text: &str| list::parse(text).unwrap()[0].command().unwrap().digest();
    let base = digest("servers:\n  - id: a\n    command: x\n    args: [one]\n");
    assert_eq!(
        base,
        digest("servers:\n  - id: a\n    command: x\n    args: [one]\n    name: Other\n")
    );
    assert_ne!(
        base,
        digest("servers:\n  - id: a\n    command: x\n    args: [two]\n")
    );
    assert_ne!(
        base,
        digest("servers:\n  - id: a\n    command: y\n    args: [one]\n")
    );
    assert_ne!(
        base,
        digest("servers:\n  - id: a\n    command: x\n    args: [one]\n    env: { A: \"$B\" }\n")
    );
}

#[test]
fn an_approval_is_kept_per_server_and_command_and_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("approvals.json");
    let approvals = Approvals::file(file.clone());
    assert!(!approvals.approved("a", "one"));
    approvals.approve("a", "one").unwrap();
    assert!(Approvals::file(file.clone()).approved("a", "one"));
    assert!(!Approvals::file(file.clone()).approved("b", "one"));
    approvals.approve("a", "two").unwrap();
    let again = Approvals::file(file);
    assert!(again.approved("a", "two"));
    assert!(!again.approved("a", "one"));
}

#[test]
fn approvals_made_at_once_are_all_saved() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("approvals.json");
    let approvals = Approvals::file(file.clone());
    let ids: Vec<String> = (0..8).map(|n| format!("server-{n}")).collect();
    std::thread::scope(|scope| {
        for id in &ids {
            let approvals = &approvals;
            scope.spawn(move || approvals.approve(id, "one").unwrap());
        }
    });
    let again = Approvals::file(file);
    for id in &ids {
        assert!(again.approved(id, "one"), "{id} was saved");
    }
}

#[test]
fn stderr_keeps_the_last_lines_and_redacts_secret_looking_ones() {
    let ring = stdio::Stderr::default();
    for i in 0..250 {
        ring.push(&format!("line {i}"));
    }
    let lines = ring.lines();
    assert_eq!(lines.len(), stdio::STDERR_LINES);
    assert_eq!(lines[0], "line 50");
    for secret in [
        "Authorization: Bearer abc",
        "api_key=abc",
        "TOKEN=abc",
        "password: hunter2",
        "client secret abc",
    ] {
        ring.push(secret);
        assert_eq!(ring.last().unwrap(), "[redacted]");
    }
    assert!(ring
        .lines()
        .iter()
        .all(|l| !l.contains("abc") && !l.contains("hunter2")));
}

#[test]
fn stderr_masks_token_shaped_runs_and_keeps_the_rest_of_the_line() {
    // Fake values only, shaped like the real ones; split so no source line holds a whole one.
    for (line, kept) in [
        (
            concat!("auth failed with ya29.a0FAKEfak", "e0123_fake-456 at start"),
            ["auth failed with", "at start"],
        ),
        (
            concat!("using gh", "p_FAKEfake0123456789FAKEfake now"),
            ["using", "now"],
        ),
        (
            concat!("got s", "k-FAKEfake0123456789abcdef from env"),
            ["got", "from env"],
        ),
        (
            concat!(
                "jwt eyJ",
                "hbGciOiJub25lIn0.",
                "eyJzdWIiOiJmYWtlIn0.ZmFrZXNpZw rejected"
            ),
            ["jwt", "rejected"],
        ),
        (
            "id 0123456789abcdef0123456789abcdef01 refused",
            ["id", "refused"],
        ),
        (
            "blob QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0123456789 dropped",
            ["blob", "dropped"],
        ),
    ] {
        let shown = stdio::redact(line);
        assert!(shown.contains("[redacted]"), "{shown}");
        for word in kept {
            assert!(shown.contains(word), "{shown} keeps {word}");
        }
        assert!(!shown.to_ascii_lowercase().contains("fake"), "{shown}");
        assert!(!shown.contains("0123456789"), "{shown}");
    }
    // A long word, a path and a version are not tokens.
    for plain in [
        "listening on /srv/a_very_long_directory_name_without_any_numbers_in_it",
        "fixture-mcp 1.2.3 ready",
    ] {
        assert_eq!(stdio::redact(plain), plain);
    }
}

#[test]
fn the_restart_backoff_doubles_to_a_minute() {
    let secs: Vec<u64> = (1..=8).map(|n| stdio::backoff(n).as_secs()).collect();
    assert_eq!(secs, [1, 2, 4, 8, 16, 32, 60, 60]);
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
    assert_eq!(
        fixture
            .initializes
            .load(std::sync::atomic::Ordering::SeqCst),
        0
    );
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
    hub.tools(&agent(), "up").await.unwrap();
    assert_eq!(
        fixture
            .initializes
            .load(std::sync::atomic::Ordering::SeqCst),
        1
    );
}

#[tokio::test]
async fn a_401_without_an_oauth_login_names_the_auth_setting() {
    // mcp_login logs in only to an OAuth server, so "Needs login" would lead nowhere.
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    store_token(&store, "wrong-token").await;
    let (_dir, hub) = hub_for(&fixture.url, "bearer", store.clone());
    let status = hub.status("up").await.unwrap().status;
    let Status::Error(reason) = &status else {
        panic!("{status:?}");
    };
    assert!(reason.contains("auth: bearer"), "{reason}");
    assert!(reason.contains("config/mcp-servers.yml"), "{reason}");
    assert!(!reason.contains("wrong-token"), "{reason}");

    let (_dir, hub) = hub_for(&fixture.url, "none", store);
    let status = hub.status("up").await.unwrap().status;
    assert!(
        matches!(&status, Status::Error(reason) if reason.contains("auth: none")),
        "{status:?}"
    );
    let err = hub
        .call(&agent(), "up", "safe", serde_json::Map::new())
        .await
        .unwrap_err();
    assert!(
        matches!(&err, CallError::Upstream(reason) if reason.contains("auth: oauth")),
        "{err:?}"
    );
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
    let err = hub.tools(&agent(), "missing").await.err().unwrap();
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
fn the_codesense_tool_list_gains_only_the_five_hub_tools() {
    let names: Vec<String> = crate::mcp::handler::CodesenseHandler::served_tool_router()
        .list_all()
        .into_iter()
        .map(|t| t.name.to_string())
        .collect();
    let hub: Vec<&String> = names.iter().filter(|n| n.starts_with("mcp_")).collect();
    assert_eq!(hub.len(), 5, "{hub:?}");
    assert!(names.contains(&"mcp_import".to_string()));
    assert!(names.contains(&"mcp_login".to_string()));
    assert!(names.contains(&"mcp_approve".to_string()));
    assert!(names.contains(&"mcp_list".to_string()));
    assert!(names.contains(&"mcp_status".to_string()));
    assert!(names.iter().all(|n| !n.contains('.')));
}

// ---- OAuth ----

fn oauth_hub(
    url: &str,
    client_id: Option<&str>,
    store: Arc<FakeStore>,
) -> (tempfile::TempDir, Hub) {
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
            let query: std::collections::HashMap<String, String> = url::Url::parse(&url)
                .unwrap()
                .query_pairs()
                .into_owned()
                .collect();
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
    let url = seen
        .lock()
        .unwrap()
        .clone()
        .expect("the browser was opened");
    url::Url::parse(&url)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect()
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
    fixture
        .oauth
        .refresh_mode
        .store(REFRESH_INVALID_GRANT, SeqCst);
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, "expired-token", Some(1)).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    assert_eq!(hub.status("up").await.unwrap().status, Status::NeedsLogin);
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 1);
}

#[tokio::test]
async fn a_failing_token_server_is_retried_three_times_then_an_error() {
    let fixture = Fixture::start().await;
    fixture
        .oauth
        .refresh_mode
        .store(REFRESH_SERVER_ERROR, SeqCst);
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
    let logged_in = hub
        .login_with("up", browser(seen, AUTH_CODE))
        .await
        .unwrap();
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
        team_page: false,
    }
}

/// A page in team content: only the entry's `read_tools`.
fn team_tile(grants: &[&str]) -> Caller {
    Caller::Tile {
        dashboard: "test-dashboard".into(),
        grants: grants.iter().map(|g| g.to_string()).collect(),
        team_page: true,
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
        CallError::NeedsApproval {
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
            "needs-approval",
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

/// A team page may not call a tool for its readOnlyHint alone: only `read_tools` count.
#[tokio::test]
async fn a_team_page_is_refused_a_read_only_tool_that_read_tools_does_not_list() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let caller = team_tile(&["mcp:call:up"]);
    let err = hub
        .call(&caller, "up", "safe", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "tool-refused");
    let CallError::ToolRefused { reason } = err else {
        unreachable!()
    };
    assert_eq!(
        reason,
        "Pages in shared content can call only the tools listed in read_tools for up; add \
         safe there or move the page to your Private content."
    );
    assert_eq!(fixture.safe_calls.load(SeqCst), 0);
    // Its tool list is empty, so the page sees what it may call.
    let listed = hub.tools(&caller, "up").await.unwrap();
    assert!(listed
        .iter()
        .all(|t| hub.admit(&caller, "up", Some(t)).is_err()));
    // The same tool from a private tile is unchanged.
    hub.call(
        &tile(&["mcp:call:up"]),
        "up",
        "safe",
        serde_json::Map::new(),
    )
    .await
    .unwrap();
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

// ---- Reuse of a live connection ----

/// A [`FakeStore`] that counts its reads: each is a Keychain read in the app.
#[derive(Default)]
struct CountingStore {
    inner: FakeStore,
    reads: std::sync::atomic::AtomicUsize,
}

impl CredentialStore for CountingStore {
    fn get(&self, account: &str) -> Result<Option<Secret>, CredentialError> {
        self.reads.fetch_add(1, SeqCst);
        self.inner.get(account)
    }

    fn set(&self, account: &str, value: &Secret) -> Result<(), CredentialError> {
        self.inner.set(account, value)
    }

    fn delete(&self, account: &str) -> Result<(), CredentialError> {
        self.inner.delete(account)
    }
}

async fn until(what: &str, check: impl Fn() -> bool) {
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while !check() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {what}"));
}

#[tokio::test]
async fn calls_on_a_live_connection_list_the_tools_once() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    for _ in 0..5 {
        hub.call(&agent(), "up", "safe", serde_json::Map::new())
            .await
            .unwrap();
    }
    assert_eq!(hub.tools(&agent(), "up").await.unwrap().len(), 4);
    assert_eq!(fixture.safe_calls.load(SeqCst), 5);
    assert_eq!(fixture.initializes.load(SeqCst), 1);
    assert_eq!(fixture.tool_lists.load(SeqCst), 1);
}

#[tokio::test]
async fn calls_on_a_live_connection_read_the_credential_store_once() {
    let fixture = Fixture::start().await;
    let store = Arc::new(CountingStore::default());
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mcp-servers.yml");
    std::fs::write(
        &file,
        format!(
            "servers:\n  - id: up\n    url: {}\n    auth: bearer\n",
            fixture.url
        ),
    )
    .unwrap();
    let hub = Hub::new(file, HubCredentials::new(store.clone()));
    hub.credentials()
        .write(
            "up",
            &StoredCredential {
                kind: CredentialKind::Bearer,
                access_token: SENTINEL.into(),
                refresh_token: None,
                expires_at: None,
                client_id: None,
                token_endpoint: None,
            },
        )
        .await
        .unwrap();
    for _ in 0..5 {
        hub.call(&agent(), "up", "safe", serde_json::Map::new())
            .await
            .unwrap();
    }
    assert_eq!(fixture.safe_calls.load(SeqCst), 5);
    assert_eq!(store.reads.load(SeqCst), 1);
}

#[tokio::test]
async fn a_second_call_to_a_server_runs_while_the_first_is_still_waiting() {
    let fixture = Fixture::start().await;
    let (_dir, hub) = connected_hub(&fixture).await;
    let caller = agent();
    // The fixture's `accepted` tool opens its answer stream and holds it until released.
    let first = hub.call(&caller, "up", "accepted", serde_json::Map::new());
    tokio::pin!(first);
    let alongside = async {
        until("the first call to reach the server", || {
            fixture.blocked.load(SeqCst) == 1
        })
        .await;
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            hub.call(&caller, "up", "safe", serde_json::Map::new()),
        )
        .await
        .expect("the second call did not wait for the first")
    };
    let second = tokio::select! {
        _ = &mut first => panic!("the first call ended before it was released"),
        second = alongside => second,
    };
    assert!(text_of(&second.unwrap()).contains("authenticated:true"));
    assert_eq!(fixture.tool_lists.load(SeqCst), 1);
    fixture.unblock.notify_waiters();
}

#[tokio::test]
async fn a_token_refused_on_a_call_is_refreshed_once_and_the_call_tried_again() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    seed_oauth(&store, &fixture, "revoked-token", None).await;
    let (_dir, hub) = oauth_hub(&fixture.url, None, store);
    for _ in 0..3 {
        let result = hub
            .call(&agent(), "up", "safe", serde_json::Map::new())
            .await
            .unwrap();
        assert!(text_of(&result).contains("authenticated:true"));
    }
    assert_eq!(fixture.oauth.refreshes.load(SeqCst), 1);
    assert_eq!(fixture.safe_calls.load(SeqCst), 3);
    assert_eq!(fixture.tool_lists.load(SeqCst), 1);
    // A refusal on a live connection opens again once; still refused, it needs a login, and
    // the next call does not reuse the refused connection.
    let err = hub
        .call(&agent(), "up", "unauthenticated", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "needs-login");
    let initialized = fixture.initializes.load(SeqCst);
    hub.call(&agent(), "up", "safe", serde_json::Map::new())
        .await
        .unwrap();
    assert_eq!(fixture.initializes.load(SeqCst), initialized + 1);
}

// ---- Command (stdio) servers ----

/// A tiny MCP server on stdio: writes its pid to `argv[1]`, says something secret-looking and
/// something plain on stderr, lists three tools (none marked read-only), notes each list in
/// `argv[1].lists`, says its tools changed when `change` is called and exits with code 3 when
/// `crash` is called, and never answers `hang`. With `broken-once`, the first child to be called fails every `lookup` as a
/// Python server whose install vanished under it does; the next child answers. With
/// `needs-sign-in`, `lookup` answers a sign-in error until `fixture_sign_in` is called (an unlisted
/// tool, as servers that run their own login have), and `lookup` with `fail` answers an error that
/// is not about signing in.
#[cfg(unix)]
const STDIO_FIXTURE: &str = r#"
import json, os, pathlib, sys
pathlib.Path(sys.argv[1]).write_text(str(os.getpid()))
sys.stderr.write('api_key=fixture-not-a-real-key\n')
sys.stderr.write('fixture ready\n')
sys.stderr.flush()
for line in sys.stdin.buffer.raw:
    message = json.loads(line)
    if 'id' not in message:
        continue
    method = message.get('method')
    if method == 'initialize':
        version = message.get('params', {}).get('protocolVersion', '2025-06-18')
        result = {'protocolVersion': version, 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'stdio-fixture', 'version': '1'}}
    elif method == 'tools/list':
        with open(sys.argv[1] + '.lists', 'a') as lists:
            lists.write('list\n')
        result = {'tools': [
            {'name': 'lookup', 'description': 'reads, without a hint', 'inputSchema': {'type': 'object'}},
            {'name': 'write', 'description': 'changes things', 'inputSchema': {'type': 'object'}},
            {'name': 'crash', 'description': 'falls over', 'inputSchema': {'type': 'object'}},
        ]}
    elif method == 'tools/call':
        name = message['params']['name']
        if name == 'hang':
            continue
        if name == 'crash':
            sys.stderr.write('fatal: the fixture fell over\n')
            sys.stderr.flush()
            os._exit(3)
        if name == 'lookup' and 'broken-once' in sys.argv[2:]:
            broken = pathlib.Path(sys.argv[1] + '.broken')
            if not broken.exists():
                broken.write_text(str(os.getpid()))
            if broken.read_text() == str(os.getpid()):
                print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'error': {'code': -32603, 'message': "No module named 'rich.traceback'"}}), flush=True)
                continue
        if 'needs-sign-in' in sys.argv[2:]:
            signed = pathlib.Path(sys.argv[1] + '.signed-in')
            if name == 'fixture_sign_in':
                signed.write_text('yes')
                result = {'content': [{'type': 'text', 'text': 'ACTION REQUIRED: finish in the browser'}]}
                print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
                continue
            if name == 'lookup' and (message['params'].get('arguments') or {}).get('fail'):
                result = {'content': [{'type': 'text', 'text': 'quota exceeded'}], 'isError': True}
                print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
                continue
            if name == 'lookup' and not signed.exists():
                result = {'content': [{'type': 'text', 'text': 'Token expired: run fixture_sign_in'}], 'isError': True}
                print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
                continue
        if name == 'change':
            print(json.dumps({'jsonrpc': '2.0', 'method': 'notifications/tools/list_changed'}), flush=True)
        result = {'content': [{'type': 'text', 'text': 'called ' + name}]}
    elif method == 'ping':
        result = {}
    else:
        print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'error': {'code': -32601, 'message': 'no such method'}}), flush=True)
        continue
    print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
"#;

#[cfg(unix)]
struct StdioHub {
    dir: tempfile::TempDir,
    hub: Hub,
}

#[cfg(unix)]
impl StdioHub {
    fn file(&self) -> std::path::PathBuf {
        self.dir.path().join("mcp-servers.yml")
    }

    fn pid_file(&self) -> std::path::PathBuf {
        self.dir.path().join("child-pid")
    }

    fn write(&self, extra_args: &[&str]) {
        self.write_entry(extra_args, None);
    }

    /// The fixture as a server that runs its own sign-in through `fixture_sign_in`.
    fn write_sign_in(&self) {
        self.write_entry(
            &["needs-sign-in"],
            Some(serde_json::json!({"tool": "fixture_sign_in", "args": {"service": "fixture"}})),
        );
    }

    fn write_entry(&self, extra_args: &[&str], sign_in: Option<serde_json::Value>) {
        let mut args = vec![
            "-u".to_string(),
            "-c".to_string(),
            STDIO_FIXTURE.to_string(),
            self.pid_file().display().to_string(),
        ];
        args.extend(extra_args.iter().map(|a| a.to_string()));
        let mut list = serde_json::json!({"servers": [{
            "id": "files",
            "command": "/usr/bin/python3",
            "args": args,
            "env": {"FIXTURE_MODE": "plain", "FIXTURE_TOKEN": "$FIXTURE_TOKEN_FROM_APP"},
            "read_tools": ["lookup"],
        }]});
        if let Some(sign_in) = sign_in {
            list["servers"][0]["sign_in"] = sign_in;
        }
        std::fs::write(self.file(), serde_yaml::to_string(&list).unwrap()).unwrap();
    }

    /// A command that starts a grandchild (`sleep`, its pid in the pid file) and exits at once,
    /// before it answers anything.
    fn write_dying(&self) {
        let list = serde_json::json!({"servers": [{
            "id": "files",
            "command": "/bin/sh",
            "args": ["-c", "sleep 30 & echo $! > \"$0\"; exit 1", self.pid_file().display().to_string()],
        }]});
        std::fs::write(self.file(), serde_yaml::to_string(&list).unwrap()).unwrap();
    }

    fn new(idle: std::time::Duration) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("mcp-servers.yml");
        let hub =
            Hub::new(file, HubCredentials::new(Arc::new(FakeStore::default()))).with_idle(idle);
        let made = Self { dir, hub };
        made.write(&[]);
        made
    }

    /// Approves the entry as it is now, without starting it.
    fn pre_approve(&self) {
        let entry = self.hub.entry("files").unwrap().unwrap();
        let digest = entry.command().unwrap().digest();
        self.hub.approvals.approve("files", &digest).unwrap();
    }

    fn pid(&self) -> Option<u32> {
        std::fs::read_to_string(self.pid_file())
            .ok()?
            .trim()
            .parse()
            .ok()
    }

    async fn status(&self) -> String {
        self.hub.status("files").await.unwrap().status.to_string()
    }

    /// The `tools/list` requests the children answered.
    fn lists(&self) -> usize {
        std::fs::read_to_string(self.dir.path().join("child-pid.lists"))
            .map(|text| text.lines().count())
            .unwrap_or(0)
    }

    async fn call(&self, tool: &str) -> String {
        let result = self
            .hub
            .call(&agent(), "files", tool, serde_json::Map::new())
            .await
            .unwrap();
        text_of(&result)
    }
}

#[cfg(unix)]
fn alive(pid: u32) -> bool {
    // Safety: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(unix)]
async fn eventually(what: &str, mut check: impl FnMut() -> bool) {
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while !check() {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {what}"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_command_server_waits_for_approval_and_shows_its_command_line() {
    let fx = StdioHub::new(stdio::IDLE);
    let info = fx.hub.status("files").await.unwrap();
    assert_eq!(info.status, Status::NeedsApproval);
    assert_eq!(info.status.to_string(), "Needs approval");
    let command = info.command.unwrap();
    assert!(command.starts_with("/usr/bin/python3 -u -c '"), "{command}");
    assert!(command.contains(&fx.pid_file().display().to_string()));
    assert_eq!(info.env, ["FIXTURE_MODE", "FIXTURE_TOKEN"]);
    assert_eq!(info.url, None);
    let err = fx
        .hub
        .call(&agent(), "files", "lookup", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "needs-approval");
    assert!(fx.hub.tools(&agent(), "files").await.is_err());
    assert_eq!(fx.pid(), None, "nothing starts before the approval");
    let row = tools::status(&fx.hub, "files").await;
    assert_eq!(row["result"]["status"], "Needs approval");
    assert_eq!(
        row["result"]["env"],
        serde_json::json!(["FIXTURE_MODE", "FIXTURE_TOKEN"])
    );
}

#[cfg(unix)]
#[tokio::test]
async fn an_approved_command_server_starts_on_first_use_and_counts_its_tools() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.pre_approve();
    assert_eq!(fx.pid(), None);
    fx.hub.tools(&agent(), "files").await.unwrap();
    let pid = fx.pid().expect("the first use starts the child");
    assert!(alive(pid));
    assert_eq!(fx.status().await, "Connected · 3 tools");
    // A status read neither starts a second child nor restarts this one.
    assert_eq!(fx.pid(), Some(pid));
    let result = fx
        .hub
        .call(&agent(), "files", "write", serde_json::Map::new())
        .await
        .unwrap();
    assert!(text_of(&result).contains("called write"));
}

#[cfg(unix)]
#[tokio::test]
async fn reading_the_status_or_the_list_never_starts_a_stopped_command_server() {
    let fx = StdioHub::new(std::time::Duration::from_millis(500));
    fx.pre_approve();
    assert_eq!(fx.status().await, "Stopped");
    let listed = fx.hub.servers().await.unwrap();
    assert_eq!(listed[0].status, Status::Stopped);
    assert_eq!(fx.pid(), None, "a status read starts nothing");
    // A use starts it; once it stops for idleness, reading the status keeps it stopped.
    fx.hub.tools(&agent(), "files").await.unwrap();
    let first = fx.pid().unwrap();
    eventually("the idle stop", || !alive(first)).await;
    eventually("the connection to close", || {
        fx.hub.connected_tools().is_empty()
    })
    .await;
    std::fs::remove_file(fx.pid_file()).unwrap();
    for _ in 0..3 {
        assert_eq!(fx.status().await, "Stopped");
        fx.hub.servers().await.unwrap();
    }
    assert_eq!(fx.pid(), None, "no read started it again");
}

#[cfg(unix)]
#[tokio::test]
async fn approving_starts_the_server_and_a_changed_command_needs_approval_again() {
    let fx = StdioHub::new(stdio::IDLE);
    let approved = tools::approve(&fx.hub, "files").await;
    assert_eq!(approved["status"], "ok", "{approved}");
    assert_eq!(approved["result"]["status"], "Connected · 3 tools");
    let first = fx.pid().unwrap();
    fx.write(&["--changed"]);
    assert_eq!(fx.status().await, "Needs approval");
    fx.hub.approve("files").await.unwrap();
    assert_eq!(fx.status().await, "Connected · 3 tools");
    assert_ne!(
        fx.pid(),
        Some(first),
        "the changed command runs as a new child"
    );
    let refused = tools::approve(&fx.hub, "nope").await;
    assert_eq!(refused["status"], "error");
}

#[cfg(unix)]
#[tokio::test]
async fn read_tools_lets_a_tile_call_a_tool_the_server_does_not_mark_read_only() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.pre_approve();
    let caller = tile(&["mcp:call:files"]);
    let result = fx
        .hub
        .call(&caller, "files", "lookup", serde_json::Map::new())
        .await
        .unwrap();
    assert!(text_of(&result).contains("called lookup"));
    let err = fx
        .hub
        .call(&caller, "files", "write", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "tool-refused");
    let listed = fx.hub.tools(&caller, "files").await.unwrap();
    let admitted: Vec<&str> = listed
        .iter()
        .filter(|t| fx.hub.admit(&caller, "files", Some(t)).is_ok())
        .map(|t| &*t.name)
        .collect();
    assert_eq!(admitted, ["lookup"]);
}

#[cfg(unix)]
#[tokio::test]
async fn a_team_page_calls_only_read_tools_and_only_once_the_command_is_approved() {
    let fx = StdioHub::new(stdio::IDLE);
    let caller = team_tile(&["mcp:call:files"]);
    let err = fx
        .hub
        .call(&caller, "files", "lookup", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "needs-approval");
    assert_eq!(fx.pid(), None, "nothing starts before the approval");
    fx.pre_approve();
    let result = fx
        .hub
        .call(&caller, "files", "lookup", serde_json::Map::new())
        .await
        .unwrap();
    assert!(text_of(&result).contains("called lookup"));
    let err = fx
        .hub
        .call(&caller, "files", "write", serde_json::Map::new())
        .await
        .unwrap_err();
    assert!(
        err.to_string()
            .contains("add write there or move the page to your Private content"),
        "{err}"
    );
    let listed = fx.hub.tools(&caller, "files").await.unwrap();
    let admitted: Vec<&str> = listed
        .iter()
        .filter(|t| fx.hub.admit(&caller, "files", Some(t)).is_ok())
        .map(|t| &*t.name)
        .collect();
    assert_eq!(admitted, ["lookup"]);
}

#[cfg(unix)]
#[tokio::test]
async fn a_command_server_that_times_out_is_stopped_and_the_next_call_starts_a_new_one() {
    let mut fx = StdioHub::new(std::time::Duration::from_secs(600));
    fx.pre_approve();
    fx.hub.call_timeout = std::time::Duration::from_millis(500);
    assert!(fx.call("lookup").await.contains("called lookup"));
    let first = fx.pid().unwrap();
    let err = fx
        .hub
        .call(&agent(), "files", "hang", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err, CallError::Timeout);
    eventually("the hung child to stop", || !alive(first)).await;
    assert!(fx.call("lookup").await.contains("called lookup"));
    assert_ne!(fx.pid(), Some(first), "the next call starts a new child");
}

#[cfg(unix)]
#[tokio::test]
async fn a_crashed_command_server_never_restarts_as_a_command_the_list_no_longer_has() {
    let fx = StdioHub::new(std::time::Duration::from_secs(600));
    fx.pre_approve();
    fx.call("lookup").await;
    let first = fx.pid().unwrap();
    let _ = fx
        .hub
        .call(&agent(), "files", "crash", serde_json::Map::new())
        .await;
    eventually("the child to exit", || !alive(first)).await;
    // Edited before its restart: the new command line is not approved yet, the old one still is.
    fx.write(&["edited"]);
    // Past the first backoff (1 s), when the old command would have started again.
    tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
    assert_eq!(fx.pid(), Some(first), "the old command started again");
    assert_eq!(fx.status().await, "Needs approval");
}

#[cfg(unix)]
#[tokio::test]
async fn a_server_taken_off_the_list_is_stopped_and_forgotten() {
    let fx = StdioHub::new(std::time::Duration::from_secs(600));
    fx.pre_approve();
    fx.call("lookup").await;
    let pid = fx.pid().unwrap();
    fx.hub.note_sign_in("files", SignInState::SignedIn);
    std::fs::write(fx.file(), "servers: []\n").unwrap();
    assert!(fx.hub.servers().await.unwrap().is_empty());
    eventually("the removed server's child to stop", || !alive(pid)).await;
    assert!(fx.hub.slots.lock().unwrap().is_empty());
    assert!(fx.hub.health.lock().unwrap().is_empty());
    assert_eq!(fx.hub.sign_in_state("files"), None);
}

#[cfg(unix)]
#[tokio::test]
async fn a_crash_shows_its_redacted_stderr_then_restarts_after_the_backoff() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.pre_approve();
    fx.hub.tools(&agent(), "files").await.unwrap();
    let first = fx.pid().unwrap();
    let err = fx
        .hub
        .call(&agent(), "files", "crash", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "upstream");
    eventually("the child to exit", || !alive(first)).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let status = fx.status().await;
    assert!(
        status.starts_with("Error: the server exited with code 3"),
        "{status}"
    );
    assert!(status.contains("fatal: the fixture fell over"), "{status}");
    assert!(status.contains("restarting in"), "{status}");
    assert!(!status.contains("fixture-not-a-real-key"));
    // The watcher restarts it after the first backoff (1 s), without a use.
    eventually("the restart", || fx.pid().is_some_and(|pid| pid != first)).await;
    let mut connected = String::new();
    for _ in 0..100 {
        connected = fx.status().await;
        if connected == "Connected · 3 tools" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(connected, "Connected · 3 tools");
}

#[cfg(unix)]
#[tokio::test]
async fn a_failed_start_counts_one_crash_schedules_one_restart_and_leaves_no_child() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.write_dying();
    fx.pre_approve();
    fx.hub.tools(&agent(), "files").await.unwrap_err();
    eventually("the grandchild's pid", || fx.pid().is_some()).await;
    let grandchild = fx.pid().unwrap();
    // The watcher reports within its 50 ms stderr grace; the first backoff is 1 s, so the one
    // restart is still waiting when this looks.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let health = fx.hub.health("files");
    assert_eq!(
        lock_health(&health).crashes(),
        1,
        "one crash for one failed start"
    );
    assert_eq!(
        lock_health(&health).pending_restarts(),
        1,
        "one restart task in flight"
    );
    let status = fx.status().await;
    assert!(status.starts_with("Error: "), "{status}");
    assert!(status.contains("restarting in"), "{status}");
    eventually("the grandchild to be killed with its group", || {
        !alive(grandchild)
    })
    .await;
}

#[cfg(unix)]
#[tokio::test]
async fn an_unused_command_server_stops_after_the_idle_time_and_starts_on_the_next_use() {
    let fx = StdioHub::new(std::time::Duration::from_millis(500));
    fx.pre_approve();
    fx.hub.tools(&agent(), "files").await.unwrap();
    let first = fx.pid().unwrap();
    eventually("the idle stop", || !alive(first)).await;
    eventually("the connection to close", || {
        fx.hub.connected_tools().is_empty()
    })
    .await;
    fx.hub.tools(&agent(), "files").await.unwrap();
    let second = fx.pid().unwrap();
    assert_ne!(second, first);
    assert!(alive(second));
}

#[cfg(unix)]
#[tokio::test]
async fn a_closed_command_server_opens_again_and_lists_again() {
    let fx = StdioHub::new(std::time::Duration::from_millis(500));
    fx.pre_approve();
    for _ in 0..3 {
        assert!(fx.call("lookup").await.contains("called lookup"));
    }
    assert_eq!(fx.lists(), 1);
    let first = fx.pid().unwrap();
    eventually("the idle stop", || !alive(first)).await;
    eventually("the connection to close", || {
        fx.hub.connected_tools().is_empty()
    })
    .await;
    assert_eq!(fx.status().await, "Stopped");
    for _ in 0..3 {
        assert!(fx.call("lookup").await.contains("called lookup"));
    }
    assert_ne!(fx.pid(), Some(first));
    assert_eq!(fx.lists(), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn a_child_that_cannot_load_its_code_is_restarted_and_a_read_tried_once_more() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.write(&["broken-once"]);
    fx.pre_approve();
    let reader = app_caller("files", &["lookup"]);
    let result = fx
        .hub
        .call(&reader, "files", "lookup", serde_json::Map::new())
        .await
        .unwrap();
    assert!(text_of(&result).contains("called lookup"));
    let broken: u32 = std::fs::read_to_string(fx.dir.path().join("child-pid.broken"))
        .unwrap()
        .parse()
        .unwrap();
    assert_ne!(fx.pid(), Some(broken), "a new child answered");
    eventually("the broken child to stop", || !alive(broken)).await;
}

#[cfg(unix)]
#[tokio::test]
async fn an_agent_sees_the_import_error_once_and_the_next_call_reaches_a_new_child() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.write(&["broken-once"]);
    fx.pre_approve();
    let err = fx
        .hub
        .call(&agent(), "files", "lookup", serde_json::Map::new())
        .await
        .unwrap_err();
    assert!(err.to_string().contains("No module named"), "{err}");
    let broken = fx.pid().unwrap();
    assert!(fx.call("lookup").await.contains("called lookup"));
    assert_ne!(fx.pid(), Some(broken));
}

#[cfg(unix)]
#[tokio::test]
async fn a_server_with_its_own_sign_in_asks_for_it_signs_in_through_mcp_login_and_answers() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.write_sign_in();
    fx.pre_approve();
    let reader = app_caller("files", &["lookup"]);
    let unknown = tools::status(&fx.hub, "files").await;
    assert_eq!(unknown["result"]["sign_in"]["state"], "unknown");
    assert!(unknown["result"]["sign_in"]["checked_at"].is_null());
    let err = fx
        .hub
        .call(&reader, "files", "lookup", serde_json::Map::new())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "needs-login");
    let asked = tools::status(&fx.hub, "files").await;
    assert_eq!(asked["result"]["sign_in"]["state"], "needs-sign-in");
    assert!(asked["result"]["sign_in"]["checked_at"].is_u64());
    let started = tools::login(&fx.hub, "files").await;
    assert_eq!(started["status"], "ok", "{started}");
    assert_eq!(started["sign_in"]["started"], true);
    // Starting the sign-in is not being signed in: the next answer shows that.
    let pending = tools::status(&fx.hub, "files").await;
    assert_eq!(pending["result"]["sign_in"]["state"], "needs-sign-in");
    let answer = fx
        .hub
        .call(&reader, "files", "lookup", serde_json::Map::new())
        .await
        .unwrap();
    assert!(text_of(&answer).contains("called lookup"));
    let signed = tools::status(&fx.hub, "files").await;
    assert_eq!(signed["result"]["sign_in"]["state"], "signed-in");
}

#[cfg(unix)]
#[tokio::test]
async fn an_error_that_is_not_about_signing_in_stays_the_servers_answer() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.write_sign_in();
    fx.pre_approve();
    let mut args = serde_json::Map::new();
    args.insert("fail".into(), serde_json::json!(true));
    let answer = fx
        .hub
        .call(&agent(), "files", "lookup", args)
        .await
        .unwrap();
    assert_eq!(answer.is_error, Some(true));
    assert!(text_of(&answer).contains("quota exceeded"));
    let row = tools::status(&fx.hub, "files").await;
    assert_eq!(row["result"]["sign_in"]["state"], "unknown");
}

#[test]
fn a_sign_in_entry_reads_its_tool_and_defaults_when_to_the_tool_name() {
    let entries = list::parse(
        "servers:\n  - id: g\n    command: /bin/g\n    sign_in: { tool: start_auth, args: { service_name: Mail } }\n",
    )
    .unwrap();
    let sign_in = entries[0].sign_in.clone().unwrap();
    assert_eq!(sign_in.tool, "start_auth");
    assert_eq!(sign_in.args["service_name"], "Mail");
    assert_eq!(sign_in.when, ["start_auth"]);
    assert!(sign_in.asked_by("please run start_auth again"));
    assert!(!sign_in.asked_by("quota exceeded"));
}

#[test]
fn a_bad_sign_in_entry_says_why() {
    let oauth = list::parse(
        "servers:\n  - id: g\n    url: https://mcp.example.com/mcp\n    auth: oauth\n    sign_in: { tool: start_auth }\n",
    )
    .unwrap();
    assert!(reason(&oauth[0].source).contains("not auth: oauth"));
    let blank =
        list::parse("servers:\n  - id: g\n    command: /bin/g\n    sign_in: { tool: \" \" }\n")
            .unwrap();
    assert!(reason(&blank[0].source).contains("sign_in needs the tool"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_server_that_says_its_tools_changed_is_listed_again_once() {
    let fx = StdioHub::new(stdio::IDLE);
    fx.pre_approve();
    fx.call("lookup").await;
    assert_eq!(fx.lists(), 1);
    fx.call("change").await;
    eventually("the change to be noted", || {
        let slot = fx.hub.slot("files");
        let noted = slot
            .try_lock()
            .is_ok_and(|held| matches!(held.as_ref(), Some((_, conn)) if conn.needs_list()));
        noted
    })
    .await;
    fx.call("lookup").await;
    fx.call("lookup").await;
    assert_eq!(fx.lists(), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn a_command_that_is_not_there_is_an_error_not_a_hang() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mcp-servers.yml");
    std::fs::write(
        &file,
        "servers:\n  - id: gone\n    command: /nonexistent/mcp-server\n",
    )
    .unwrap();
    let hub = Hub::new(file, HubCredentials::new(Arc::new(FakeStore::default())));
    hub.approve("gone").await.unwrap();
    let status = hub.status("gone").await.unwrap().status.to_string();
    assert!(
        status.starts_with("Error: the command was not found"),
        "{status}"
    );
}

// ---- Import ----

/// Fake secret values: none may show in any output or in the written file.
const FAKE_SECRETS: [&str; 5] = [
    "FAKE-SECRET-HEADER",
    "FAKE-SECRET-QUERY",
    "FAKE-SECRET-ENV",
    "FAKE-SECRET-ARG",
    "FAKE-SECRET-USERINFO",
];

fn claude_fixture() -> serde_json::Value {
    // A URL that carries a fake password in its userinfo, put together here.
    let userinfo_url = format!(
        "https://user:{}@search.example/mcp?api_key=FAKE-SECRET-QUERY&region=eu#frag",
        FAKE_SECRETS[4]
    );
    serde_json::json!({
        "numStartups": 3,
        "mcpServers": {
            "Linear": {"type": "http", "url": "https://mcp.linear.example/mcp"},
            "github": {
                "type": "http",
                "url": "https://api.github.example/mcp",
                "headers": {"Authorization": "Bearer FAKE-SECRET-HEADER"}
            },
            "search_api": {
                "type": "http",
                "url": userinfo_url
            },
            "files": {
                "type": "stdio",
                "command": "fixture-mcp",
                "args": ["--root", "/srv/data"],
                "env": {"GITHUB_TOKEN": "FAKE-SECRET-ENV", "LOG_LEVEL": "debug"}
            },
            "leaky": {"command": "fixture-mcp", "args": ["--api-key", "FAKE-SECRET-ARG"]},
            "gone": {"command": "not-on-any-path-mcp"},
            "codesense": {"command": "fixture-mcp"}
        },
        "projects": {
            "/work/b": {"mcpServers": {"notes": {"type": "sse", "url": "https://notes.example/sse"}}},
            "/work/a": {"mcpServers": {"github": {"type": "http", "url": "https://other.example/mcp"}}}
        }
    })
}

/// A folder holding an executable `fixture-mcp`, as a PATH directory.
fn bin_dir() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fixture-mcp");
    std::fs::write(&path, "#!/bin/sh\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    dir
}

fn import_from(bin: &tempfile::TempDir, agents: &[&str]) -> tools::ImportSource {
    tools::ImportSource {
        claude: claude_fixture(),
        agent_servers: agents.iter().map(|a| a.to_string()).collect(),
        dirs: vec![
            std::path::PathBuf::from("/nonexistent-dir"),
            bin.path().to_path_buf(),
        ],
    }
}

fn import_params(
    source: Option<&str>,
    dry_run: Option<bool>,
    ids: &[&str],
) -> tools::McpImportParams {
    tools::McpImportParams {
        source: source.map(String::from),
        dry_run,
        ids: (!ids.is_empty()).then(|| ids.iter().map(|i| i.to_string()).collect()),
    }
}

fn assert_no_secret(text: &str) {
    for secret in FAKE_SECRETS {
        assert!(!text.contains(secret), "{secret} leaked into: {text}");
    }
}

fn empty_hub() -> (tempfile::TempDir, Hub) {
    let dir = tempfile::tempdir().unwrap();
    let hub = Hub::new(
        dir.path().join("config").join("mcp-servers.yml"),
        HubCredentials::new(Arc::new(FakeStore::default())),
    );
    (dir, hub)
}

fn row_of<'a>(result: &'a serde_json::Value, id: &str) -> &'a serde_json::Value {
    result["result"]["servers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap_or_else(|| panic!("no row {id} in {result}"))
}

#[test]
fn a_dry_run_lists_every_claude_server_by_name_only() {
    let (_dir, hub) = empty_hub();
    let bin = bin_dir();
    let out = tools::import(
        &hub,
        &import_params(None, None, &[]),
        &import_from(&bin, &[]),
    );
    assert_eq!(out["status"], "ok", "{out}");
    assert_no_secret(&out.to_string());
    let ids: Vec<&str> = out["result"]["servers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    // Top-level first, then projects, each in key order; the first `github` wins; never
    // `codesense`.
    assert_eq!(
        ids,
        [
            "linear",
            "files",
            "github",
            "gone",
            "leaky",
            "search-api",
            "notes"
        ]
    );

    let linear = row_of(&out, "linear");
    assert_eq!(linear["transport"], "http");
    assert_eq!(linear["auth_guess"], "oauth");
    assert_eq!(linear["url_or_command"], "https://mcp.linear.example/mcp");
    assert_eq!(linear["already_in_hub"], false);
    assert_eq!(linear["scope"], "user");

    let github = row_of(&out, "github");
    assert_eq!(github["auth_guess"], "bearer-env");
    assert_eq!(github["header_names"], serde_json::json!(["Authorization"]));
    assert_eq!(github["url_or_command"], "https://api.github.example/mcp");

    let search = row_of(&out, "search-api");
    assert_eq!(search["auth_guess"], "bearer-env");
    assert_eq!(search["url_or_command"], "https://search.example/mcp");

    let files = row_of(&out, "files");
    assert_eq!(files["transport"], "stdio");
    assert_eq!(files["auth_guess"], "server-owned");
    let resolved = bin.path().join("fixture-mcp").display().to_string();
    assert_eq!(
        files["url_or_command"],
        format!("{resolved} --root /srv/data")
    );
    assert_eq!(
        files["env_names"],
        serde_json::json!(["GITHUB_TOKEN", "LOG_LEVEL"])
    );
    assert!(files.get("blocked").is_none());

    let leaky = row_of(&out, "leaky");
    assert!(leaky["blocked"]
        .as_str()
        .unwrap()
        .contains("looks like a secret"));
    assert_eq!(
        leaky["url_or_command"],
        format!("{resolved} --api-key [redacted]")
    );

    let gone = row_of(&out, "gone");
    assert!(gone["blocked"].as_str().unwrap().contains("not found"));

    let notes = row_of(&out, "notes");
    assert_eq!(notes["scope"], "project");
    assert_eq!(notes["transport"], "http");
}

#[tokio::test]
async fn an_import_writes_entries_by_reference_and_never_a_secret() {
    let (_dir, hub) = empty_hub();
    let bin = bin_dir();
    let from = import_from(&bin, &[]);
    let out = tools::import(
        &hub,
        &import_params(
            Some("claude"),
            Some(false),
            &[
                "linear",
                "github",
                "search-api",
                "files",
                "leaky",
                "gone",
                "nope",
            ],
        ),
        &from,
    );
    assert_eq!(out["status"], "ok", "{out}");
    assert_no_secret(&out.to_string());
    assert_eq!(
        out["result"]["written"],
        serde_json::json!(["linear", "github", "search-api", "files"])
    );
    let skipped: Vec<&str> = out["result"]["skipped"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(skipped, ["leaky", "gone", "nope"]);
    let notes = out["result"]["notes"].to_string();
    assert!(
        notes.contains("github") && notes.contains("mcp_login"),
        "{notes}"
    );
    assert!(notes.contains("mcp_approve"), "{notes}");

    let text = std::fs::read_to_string(hub.file()).unwrap();
    assert_no_secret(&text);
    let entries = list::parse(&text).unwrap();
    let by_id = |id: &str| entries.iter().find(|e| e.id == id).unwrap();
    assert_eq!(by_id("linear").auth, AuthKind::Oauth);
    assert_eq!(by_id("github").auth, AuthKind::Bearer);
    assert_eq!(by_id("search-api").auth, AuthKind::Bearer);
    assert!(
        matches!(&by_id("search-api").source, Source::Http { url } if url == "https://search.example/mcp?region=eu")
    );
    let files = by_id("files").command().unwrap();
    assert_eq!(
        files.command,
        bin.path().join("fixture-mcp").display().to_string()
    );
    assert_eq!(files.args, ["--root", "/srv/data"]);
    assert!(files.env.contains(&(
        "GITHUB_TOKEN".to_string(),
        list::EnvValue::Ref("GITHUB_TOKEN".into())
    )));
    assert!(files.env.contains(&(
        "LOG_LEVEL".to_string(),
        list::EnvValue::Ref("LOG_LEVEL".into())
    )));
    assert!(entries
        .iter()
        .all(|e| e.imported_from.as_deref() == Some("claude")));

    // mcp_list shows the imported servers, connected or not, and where they came from.
    let listed = tools::list(&hub).await;
    assert_no_secret(&listed.to_string());
    let rows = listed["result"]["servers"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    assert!(rows.iter().all(|r| r["imported_from"] == "claude"));
    let files_row = rows.iter().find(|r| r["id"] == "files").unwrap();
    assert_eq!(files_row["status"], "Needs approval");
    let linear_row = rows.iter().find(|r| r["id"] == "linear").unwrap();
    assert_eq!(linear_row["status"], "Needs login");

    // A second run sees them in the hub and does not write them twice.
    let again = tools::import(&hub, &import_params(None, None, &[]), &from);
    assert_eq!(row_of(&again, "linear")["already_in_hub"], true);
    assert_eq!(row_of(&again, "notes")["already_in_hub"], false);
    let twice = tools::import(&hub, &import_params(None, Some(false), &["linear"]), &from);
    assert_eq!(twice["result"]["written"], serde_json::json!([]));
    assert_eq!(
        list::parse(&std::fs::read_to_string(hub.file()).unwrap())
            .unwrap()
            .len(),
        4
    );
}

#[test]
fn an_apply_needs_ids_and_a_known_source() {
    let (_dir, hub) = empty_hub();
    let bin = bin_dir();
    let from = import_from(&bin, &[]);
    let out = tools::import(&hub, &import_params(None, Some(false), &[]), &from);
    assert_eq!(out["status"], "error");
    let out = tools::import(&hub, &import_params(Some("elsewhere"), None, &[]), &from);
    assert_eq!(out["status"], "error");
    assert!(!hub.file().exists());
}

#[test]
fn the_agents_source_resolves_the_names_agents_list() {
    let (_dir, hub) = empty_hub();
    let bin = bin_dir();
    let from = import_from(&bin, &["files", "github", "files", "not-defined"]);
    let out = tools::import(&hub, &import_params(Some("agents"), None, &[]), &from);
    assert_no_secret(&out.to_string());
    let ids: Vec<&str> = out["result"]["servers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["files", "github"]);
    assert_eq!(
        out["result"]["unresolved"],
        serde_json::json!(["not-defined"])
    );
    let applied = tools::import(
        &hub,
        &import_params(Some("agents"), Some(false), &["files"]),
        &from,
    );
    assert_eq!(applied["result"]["written"], serde_json::json!(["files"]));
    let entries = list::parse(&std::fs::read_to_string(hub.file()).unwrap()).unwrap();
    assert_eq!(entries[0].imported_from.as_deref(), Some("agents"));
}

#[test]
fn appending_keeps_the_files_own_text_and_comments() {
    let entry = import::entry(
        &import::from_claude(
            &serde_json::json!({"mcpServers": {"new": {"url": "https://new.example/mcp"}}}),
            &[],
        )[0],
        "claude",
    )
    .0;
    let text = "# The team's servers.\nservers:\n  # Linear, for issues.\n  - id: linear\n    url: https://mcp.linear.example/mcp\n    auth: oauth\n";
    let out = import::append(text, std::slice::from_ref(&entry)).unwrap();
    assert!(out.starts_with(text), "{out}");
    let entries = list::parse(&out).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[1].id, "new");
    assert_eq!(entries[1].auth, AuthKind::Oauth);
    // An empty file, and one whose servers key is not last, still come out valid.
    assert_eq!(
        list::parse(&import::append("", std::slice::from_ref(&entry)).unwrap())
            .unwrap()
            .len(),
        1
    );
    let other = "servers:\n  - id: a\n    url: https://a.example/mcp\nnotes: kept\n";
    let out = import::append(other, std::slice::from_ref(&entry)).unwrap();
    assert_eq!(list::parse(&out).unwrap().len(), 2);
    assert!(out.contains("notes"));
}

#[test]
fn import_helpers_normalize_ids_and_resolve_commands() {
    assert_eq!(
        import::hub_id("My_Server.v2").as_deref(),
        Some("my-server-v2")
    );
    assert_eq!(import::hub_id("codesense"), None);
    assert_eq!(import::hub_id("__"), None);
    let long = import::hub_id(&format!("{} tail", "a".repeat(63))).unwrap();
    assert_eq!(long, "a".repeat(63));
    assert!(crate::verbs::capabilities::valid_server_id(&long));
    let bin = bin_dir();
    let dirs = vec![bin.path().to_path_buf()];
    let resolved = bin.path().join("fixture-mcp").display().to_string();
    assert_eq!(
        import::resolve_command("fixture-mcp", &dirs),
        Some(resolved)
    );
    assert_eq!(import::resolve_command("missing-mcp", &dirs), None);
    assert_eq!(
        import::resolve_command("/abs/tool", &dirs).as_deref(),
        Some("/abs/tool")
    );
    assert_eq!(import::resolve_command("./relative", &dirs), None);
}

fn app_caller(server: &str, read_tools: &[&str]) -> Caller {
    Caller::App {
        app: "fixture".into(),
        server: server.into(),
        read_tools: read_tools.iter().map(|t| t.to_string()).collect(),
    }
}

#[tokio::test]
async fn an_app_calls_only_its_listed_read_only_tools_on_its_own_server() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    store_token(&store, SENTINEL).await;
    let (_dir, hub) = hub_for(&fixture.url, "bearer", store);
    let args = serde_json::Map::new;

    // A listed tool the server marks read-only.
    hub.call(&app_caller("up", &["safe"]), "up", "safe", args())
        .await
        .unwrap();
    assert_eq!(fixture.safe_calls.load(SeqCst), 1);

    // Not in the manifest's read_tools.
    let refused = hub.call(&app_caller("up", &[]), "up", "safe", args()).await;
    assert!(
        matches!(&refused, Err(CallError::ToolRefused { reason }) if reason.contains("apps/fixture/app.yaml")),
        "{refused:?}"
    );
    // Listed by the app, but the server does not mark it read-only and the entry does not list it.
    let refused = hub
        .call(&app_caller("up", &["expire"]), "up", "expire", args())
        .await;
    assert!(
        matches!(&refused, Err(CallError::ToolRefused { reason }) if reason.contains("not marked read-only")),
        "{refused:?}"
    );
    // A tool the server does not have.
    let refused = hub
        .call(&app_caller("up", &["nope"]), "up", "nope", args())
        .await;
    assert!(
        matches!(refused, Err(CallError::ToolRefused { .. })),
        "{refused:?}"
    );
    // Another server than the app's own.
    let refused = hub
        .call(&app_caller("other", &["safe"]), "up", "safe", args())
        .await;
    assert_eq!(refused.err(), Some(CallError::NotGranted));

    // None of the refused calls reached the server.
    assert_eq!(fixture.safe_calls.load(SeqCst), 1);
    assert_eq!(fixture.expired_mutations.load(SeqCst), 0);
}

#[tokio::test]
async fn the_entrys_read_tools_admit_an_unmarked_tool_the_app_lists() {
    let fixture = Fixture::start().await;
    let store = Arc::new(FakeStore::default());
    store_token(&store, SENTINEL).await;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mcp-servers.yml");
    std::fs::write(
        &file,
        format!(
            "servers:\n  - id: up\n    url: {}\n    auth: bearer\n    read_tools: [lost]\n",
            fixture.url
        ),
    )
    .unwrap();
    let hub = Hub::new(file, HubCredentials::new(store));
    let _ = hub
        .call(
            &app_caller("up", &["lost"]),
            "up",
            "lost",
            serde_json::Map::new(),
        )
        .await;
    assert_eq!(fixture.lost_mutations.load(SeqCst), 1);
}
