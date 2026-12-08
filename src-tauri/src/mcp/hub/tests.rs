// SPDX-License-Identifier: MIT
use super::*;
use crate::commands::credential_store::FakeStore;
use crate::mcp::local_mcp_relay::http_fixture::{Fixture, SENTINEL};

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
    })
    .unwrap();
    assert_eq!(
        json,
        serde_json::json!({"kind":"oauth","access_token":"a","refresh_token":"r","expires_at":5})
    );
}

#[test]
fn the_codesense_tool_list_gains_only_the_two_hub_tools() {
    let names: Vec<String> = crate::mcp::handler::CodesenseHandler::served_tool_router()
        .list_all()
        .into_iter()
        .map(|t| t.name.to_string())
        .collect();
    let hub: Vec<&String> = names.iter().filter(|n| n.starts_with("mcp_")).collect();
    assert_eq!(hub.len(), 2, "{hub:?}");
    assert!(names.contains(&"mcp_list".to_string()));
    assert!(names.contains(&"mcp_status".to_string()));
    assert!(names.iter().all(|n| !n.contains('.')));
}
