// SPDX-License-Identifier: MIT
use crate::{commands::agent_inbox::AppInboxHost, http::AppState};
use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Extension, Router,
};

pub fn router() -> Router<AppState> {
    Router::new().route("/media/v1/{sha256}", get(serve))
}

async fn serve(
    State(state): State<AppState>,
    frame: Option<Extension<crate::dashboard_stream::frame::FrameRecord>>,
    Path(sha): Path<String>,
) -> Response {
    // The frame boundary has already admitted this request for its frame: a
    // same-origin asset request (such as this `<img>`) by its frame host, since
    // WebKit sends no SameSite cookie from a cross-site embed; anything else only
    // with the frame's token. Grant and visibility below bind to that frame.
    let Some(Extension(frame)) = frame else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if !inbox_granted(&frame) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let host = AppInboxHost::port(state.app_handle.clone());
    let teams =
        if crate::verbs::check_frame_capability(&frame, "inboxRollup", &serde_json::json!({}))
            .is_ok()
        {
            host.synced_teams().await.unwrap_or_default()
        } else {
            frame
                .grant
                .team
                .iter()
                .map(|t| crate::commands::dashboard_launch::LaunchTeam {
                    org: t.org.clone(),
                    team: t.team.clone(),
                })
                .collect()
        };
    let Some((team, attachment)) = authorizing_attachment(&*host, teams, &sha).await else {
        return StatusCode::FORBIDDEN.into_response();
    };
    // Authorized: the bytes come from memory or the disk cache, or are fetched again
    // under the config of the team that carries the image.
    let Some(media) = crate::media::app_state(&state.app_handle) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // The team is indexed before its media is served.
    crate::media::index_new_teams(&media, &*host, std::slice::from_ref(&team)).await;
    respond(&media, &host.media_config(&team), &attachment).await
}

/// The first of `teams` with a message carrying `sha` as a cached image, and that attachment
/// as presented. Only those teams' messages authorize: a row a window holds first, and only
/// when no window holds one, the newest older carrier, read by id. A hash no message carries
/// reads nothing.
async fn authorizing_attachment(
    host: &dyn crate::commands::agent_inbox::InboxHost,
    teams: Vec<crate::commands::dashboard_launch::LaunchTeam>,
    sha: &str,
) -> Option<(
    crate::commands::dashboard_launch::LaunchTeam,
    crate::media::Attachment,
)> {
    let filter = crate::commands::agent_inbox::InboxFilter {
        scope: crate::commands::agent_inbox::InboxScope::All,
        media: Some(sha.to_string()),
        ..Default::default()
    };
    for team in teams {
        let Ok(Some(row)) = crate::commands::agent_inbox::read_carrier(host, &team, &filter).await
        else {
            continue;
        };
        if let Some(attachment) = crate::media::cached_attachment(&row.attachments, sha) {
            return Some((team, attachment.clone()));
        }
    }
    None
}

/// The authorized image `attachment`: from memory or the disk cache, or fetched again
/// when the config of the team that carries it admits a re-fetch.
pub(crate) async fn respond(
    media: &std::sync::Arc<crate::media::MediaState>,
    config: &crate::media::Config,
    attachment: &crate::media::Attachment,
) -> Response {
    let sha = attachment.sha256.as_deref().unwrap_or_default();
    match media.read(config, attachment).await {
        Ok(bytes) => image_response(bytes, media.is_memory_only(sha, Some(attachment))),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

fn inbox_granted(frame: &crate::dashboard_stream::frame::FrameRecord) -> bool {
    crate::verbs::check_frame_capability(frame, "inbox", &serde_json::json!({})).is_ok()
}
/// The image, typed by its bytes. A memory-only (provider) sha is `no-store`, so the
/// WebView's HTTP cache never writes it to disk; any other sha is immutable by hash.
fn image_response(bytes: impl Into<axum::body::Bytes>, memory_only: bool) -> Response {
    let bytes = bytes.into();
    let cache = if memory_only {
        "no-store"
    } else {
        "private, max-age=31536000, immutable"
    };
    match crate::media::inspect(&bytes) {
        Ok((mime, _, _)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (header::CACHE_CONTROL, cache),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::dashboard_stream::frame::{FrameCallerKind, FrameGrant, FramePolicy, FrameStore};
    #[tokio::test]
    async fn media_bytes_require_inbox_read_and_serve_verified_type_and_cache_headers() {
        let frames = FrameStore::default();
        let grant = FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "inbox".into(),
            slot: "right-pane".into(),
            team: None,
            scope: "open".into(),
        };
        let mut frame = frames.mint_with_grant(
            9321,
            grant,
            "/ctx".into(),
            "builtin:inbox".into(),
            "/ctx".into(),
            FramePolicy::default(),
            None,
            vec!["context:read".into()],
            FrameCallerKind::Builtin,
        );
        assert!(!inbox_granted(&frame));
        frame.effective_grant = vec!["inbox:read:team".into()];
        assert!(inbox_granted(&frame));
        let response = image_response(b"GIF89a\x02\x00\x03\x00".to_vec(), false);
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "image/gif");
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );
        assert!(response.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .contains("immutable"));
        assert_eq!(
            image_response(b"<svg/>".to_vec(), false).status(),
            StatusCode::NOT_FOUND
        );
    }

    fn image(
        url: &str,
        own: bool,
        sha: &str,
        provider: crate::media::MediaProvider,
    ) -> crate::media::Attachment {
        let mut a =
            crate::media::Attachment::remote(url, "cat", &crate::media::Config::default(), own)
                .unwrap();
        a.sha256 = Some(sha.into());
        a.state = "cached".into();
        a.media_provider = Some(provider);
        a
    }

    fn cache_control(response: &Response) -> String {
        response.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .to_string()
    }

    #[tokio::test]
    async fn provider_shas_are_no_store_and_disk_shas_stay_immutable() {
        use crate::media::{Config, FakeFetch, MediaProvider, MediaState};
        use sha2::Digest as _;
        let gif = |n: u8| [b"GIF89a\x02\x00\x03\x00".as_slice(), &[n][..]].concat();
        let sha = |bytes: &[u8]| format!("{:x}", sha2::Sha256::digest(bytes));
        let fetch = std::sync::Arc::new(FakeFetch::default());
        let dir = tempfile::tempdir().unwrap();
        let media = MediaState::for_test(dir.path().join("inbox-media"), fetch.clone());
        // Every serve the route makes reaches the serve hook (the provider view pings).
        let served = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = served.clone();
        media.when_served(std::sync::Arc::new(move |_: &str| {
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }));
        let config = Config {
            hosts: vec!["*.giphy.com".into(), "example.com".into()],
            ..Config::default()
        };
        let owner = |id| crate::media::index::Owner {
            org: "acme".into(),
            team: "a".into(),
            message_id: id,
            chat: None,
        };

        // Sent from GIPHY by this machine: after a restart the route fetches it again
        // and serves it from memory, `no-store`.
        let giphy = "https://i.giphy.com/a.gif";
        fetch.serve(giphy, &gif(1), giphy, None);
        let direct = image(giphy, true, &sha(&gif(1)), MediaProvider::Giphy);
        media.note(&owner(1), 1, std::slice::from_ref(&direct));
        let response = respond(&media, &config, &direct).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(cache_control(&response), "no-store");
        assert_eq!(fetch.calls(), vec![giphy.to_string()]);
        assert_eq!(
            served.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "a re-fetch is a serve"
        );

        // Reached GIPHY through a redirect: its `mediaProvider` is giphy, so `no-store` too.
        let plain = "https://example.com/b.gif";
        fetch.serve(plain, &gif(2), "https://media.giphy.com/b.gif", None);
        let fetched = media
            .fetch(
                &config,
                crate::media::Attachment::remote(plain, "cat", &config, true).unwrap(),
                true,
            )
            .await
            .unwrap();
        assert_eq!(fetched.media_provider, Some(MediaProvider::Giphy));
        media.note(&owner(2), 2, std::slice::from_ref(&fetched));
        let response = respond(&media, &config, &fetched).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(cache_control(&response), "no-store");
        // The attachment's own fields count before the index has it.
        let mut unindexed = fetched.clone();
        unindexed.source_url = Some("https://example.com/unindexed.gif".into());
        let fresh = MediaState::for_test(dir.path().join("other-cache"), fetch.clone());
        assert!(fresh.is_memory_only(fetched.sha256.as_deref().unwrap(), Some(&unindexed)));

        // Anything else is on disk and immutable by hash.
        let other = "https://example.com/c.gif";
        fetch.serve(other, &gif(3), other, None);
        let fetched = media
            .fetch(
                &config,
                crate::media::Attachment::remote(other, "cat", &config, true).unwrap(),
                true,
            )
            .await
            .unwrap();
        media.note(&owner(3), 3, std::slice::from_ref(&fetched));
        assert!(media
            .dir()
            .join(fetched.sha256.as_deref().unwrap())
            .is_file());
        let response = respond(&media, &config, &fetched).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(!cache_control(&response).contains("no-store"));
        assert!(cache_control(&response).contains("immutable"));
        assert_eq!(served.load(std::sync::atomic::Ordering::SeqCst), 3);
    }

    /// One store per team under `dir`, each team projected with a window of `W` rows per
    /// recipient class.
    struct MediaHost {
        dir: tempfile::TempDir,
        views: std::sync::Mutex<
            std::collections::HashMap<String, crate::commands::agent_inbox::InboxView>,
        >,
    }
    const W: usize = 5;
    type Team = crate::commands::dashboard_launch::LaunchTeam;
    fn team(name: &str) -> Team {
        Team {
            org: "acme".into(),
            team: name.into(),
        }
    }
    impl MediaHost {
        fn path(&self, team: &str) -> std::path::PathBuf {
            self.dir.path().join(team).join("weft.sqlite3")
        }
        /// A message in `team` carrying the image `sha`, fetched from a URL and stored in
        /// `state`.
        fn carrying(&self, team: &str, sha: &str, state: &str) -> i64 {
            self.carrying_from(team, sha, state, true)
        }
        /// As [`MediaHost::carrying`], the image fetched from a URL or not.
        fn carrying_from(&self, team: &str, sha: &str, state: &str, fetched: bool) -> i64 {
            use crate::weft::inbox;
            let store = crate::weft::WeftStore::open(self.path(team)).unwrap();
            let id = inbox::inbox_insert(
                &store,
                "agent",
                inbox::HUMAN,
                "look",
                None,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let mut image = crate::media::Attachment::remote(
                "https://example.com/cat.gif",
                "cat",
                &crate::media::Config::default(),
                false,
            )
            .unwrap();
            image.sha256 = Some(sha.into());
            image.state = state.into();
            if !fetched {
                image.source_url = None;
            }
            inbox::inbox_set_attachments(&store, id, &[image]).unwrap();
            id
        }
        /// `n` plain messages in `team` to the human and as many to an agent.
        fn plain(&self, team: &str, n: usize) {
            use crate::weft::inbox;
            let store = crate::weft::WeftStore::open(self.path(team)).unwrap();
            for i in 0..n {
                for to in [inbox::HUMAN, "agent"] {
                    inbox::inbox_insert(
                        &store,
                        "agent",
                        to,
                        &format!("note {i}"),
                        None,
                        None,
                        None,
                        None,
                        None,
                    )
                    .unwrap();
                }
            }
        }
        async fn project(&self, name: &str) {
            use crate::commands::agent_inbox::InboxHost as _;
            let mut projection = crate::live_hub::inbox::InboxProjection::with_window(W);
            let batch = crate::live_hub::inbox::read_batch(self.path(name), true, vec![])
                .await
                .unwrap();
            let sessions = self.sessions().await.unwrap();
            projection.apply_batch(self, &sessions, &team(name), batch, &[]);
            let view = projection.view_parts(&team(name)).build();
            self.views.lock().unwrap().insert(name.into(), view);
        }
    }
    #[async_trait::async_trait]
    impl crate::commands::agent_inbox::InboxHost for MediaHost {
        /// `e` blocks images fetched from a URL.
        fn media_config(&self, team: &Team) -> crate::media::Config {
            let mut config: crate::media::Config = Default::default();
            if team.team == "e" {
                config.remote = crate::media::Remote::Off;
            }
            config
        }
        async fn team_store(&self, team: &Team) -> Result<std::path::PathBuf, String> {
            Ok(self.path(&team.team))
        }
        async fn active_team(&self) -> Result<Team, String> {
            Ok(team("a"))
        }
        fn launch_team(&self, _handle: &str) -> Option<Team> {
            None
        }
        fn handle_for_session(&self, _session_id: &str) -> Option<String> {
            None
        }
        async fn sessions(&self) -> Result<crate::commands::agent_inbox::KnownSessions, String> {
            Ok(crate::commands::agent_inbox::KnownSessions::new(vec![]))
        }
        fn has_handle(&self, _handle: &str) -> bool {
            false
        }
        fn display_name(&self, _handle: &str) -> Option<String> {
            None
        }
        /// A team it never projected has no projection: the read projects its store.
        fn projected_inbox(
            &self,
            team: &Team,
        ) -> Option<Result<crate::commands::agent_inbox::InboxView, String>> {
            self.views.lock().unwrap().get(&team.team).cloned().map(Ok)
        }
        fn inbox_changed(&self, _changes: &[(Team, Vec<i64>)]) {}
    }

    /// Only a message in a granted team that carries the hash as a cached image authorizes
    /// it. A window row that carries it authorizes with no store read; an image older than
    /// every window is found through the index, reading one row that carries it; a hash no
    /// message carries reads nothing.
    #[tokio::test]
    async fn the_window_authorizes_first_and_the_index_reads_one_older_carrier() {
        let host = MediaHost {
            dir: tempfile::tempdir().unwrap(),
            views: Default::default(),
        };
        let sha = |c: char| c.to_string().repeat(64);
        host.carrying("a", &sha('1'), "cached");
        host.carrying("a", &sha('2'), "pending");
        host.carrying("a", &sha('6'), "cached");
        host.plain("a", 2 * W);
        host.carrying("a", &sha('3'), "cached");
        host.carrying("a", &sha('6'), "cached");
        host.carrying("b", &sha('4'), "cached");
        host.plain("b", 2 * W);
        // `c` is shorter than its window; `d` is never projected.
        host.carrying("c", &sha('7'), "cached");
        host.carrying("d", &sha('8'), "cached");
        host.project("a").await;
        host.project("b").await;
        host.project("c").await;
        let reads = || {
            ["a", "b", "c", "d"]
                .map(|t| crate::live_hub::inbox::store_reads(&host.path(t)))
                .iter()
                .fold((0, 0), |(rows, pages), r| (rows + r.0, pages + r.1))
        };
        let authorize = |teams: &[&str], sha: String| {
            let teams = teams.iter().copied().map(team).collect();
            let (host, reads) = (&host, &reads);
            async move {
                let before = reads();
                let found = authorizing_attachment(host, teams, &sha).await;
                let after = reads();
                (
                    found.map(|(team, a)| (team.team, a.sha256.unwrap())),
                    (after.0 - before.0, after.1 - before.1),
                )
            }
        };
        // Older than every window: the one row that carries it, by id.
        assert_eq!(
            authorize(&["a"], sha('1')).await,
            (Some(("a".into(), sha('1'))), (1, 0))
        );
        // In the window: no store read.
        assert_eq!(
            authorize(&["a"], sha('3')).await,
            (Some(("a".into(), sha('3'))), (0, 0))
        );
        // No message carries it.
        assert_eq!(authorize(&["a", "b"], sha('5')).await, (None, (0, 0)));
        // Only a team the frame is not granted carries it.
        assert_eq!(authorize(&["a"], sha('4')).await, (None, (0, 0)));
        assert_eq!(
            authorize(&["a", "b"], sha('4')).await,
            (Some(("b".into(), sha('4'))), (1, 0))
        );
        // Stored, but not as a cached image.
        assert_eq!(authorize(&["a"], sha('2')).await, (None, (0, 0)));
        // Carried by a window row and by an older one: the window row, with no store read.
        assert_eq!(
            authorize(&["a"], sha('6')).await,
            (Some(("a".into(), sha('6'))), (0, 0))
        );
        // A team whose window holds its whole history.
        assert_eq!(
            authorize(&["c"], sha('7')).await,
            (Some(("c".into(), sha('7'))), (0, 0))
        );
        // A host with no projection projects the team's store, and still only that team's.
        assert_eq!(
            authorize(&["d"], sha('8')).await,
            (Some(("d".into(), sha('8'))), (0, 1))
        );
        assert_eq!(authorize(&["d"], sha('7')).await, (None, (0, 1)));
    }

    /// An older carrier the index selects that presents blocked is passed over for the next
    /// older one, read in bounded batches newest first: the first batch holds a carrier that
    /// authorizes, so the read stops there.
    #[tokio::test]
    async fn a_blocked_newest_carrier_passes_to_an_older_one_in_bounded_batches() {
        let host = MediaHost {
            dir: tempfile::tempdir().unwrap(),
            views: Default::default(),
        };
        let sha = "9".repeat(64);
        // Nine cached carriers not fetched from a URL, then one fetched from a URL, which
        // `e` blocks, all older than the window.
        for _ in 0..9 {
            host.carrying_from("e", &sha, "cached", false);
        }
        host.carrying("e", &sha, "cached");
        host.plain("e", 2 * W);
        MediaHost::project(&host, "e").await;
        let path = MediaHost::path(&host, "e");
        let before = crate::live_hub::inbox::store_reads(&path);
        let found = authorizing_attachment(&host, vec![team("e")], &sha).await;
        let after = crate::live_hub::inbox::store_reads(&path);
        let found = found.map(|(team, a)| (team.team, a.source_url, a.sha256.unwrap()));
        assert_eq!(found, Some(("e".into(), None, sha)));
        // One batch of eight of the ten carriers: the blocked one and seven older.
        assert_eq!((after.0 - before.0, after.1 - before.1), (8, 0));
    }
}
