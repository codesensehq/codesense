// SPDX-License-Identifier: MIT
use super::*;
use crate::context_repo::caller_scope::tests::AppFixture;

#[test]
fn absolute_parent_paths_validate_and_read_only_shared_content() {
    let f = AppFixture::new();
    let denied = f.fixture.path("parent", "content/secret.md");
    let missing = f.fixture.path("parent", "content/missing.md");
    let shared = f.fixture.path("parent", "content/shared.md");
    assert_eq!(
        validate_context_path(&denied, f.app.handle()),
        validate_context_path(&missing, f.app.handle())
    );
    assert!(validate_context_path(&shared, f.app.handle()).is_ok());
    let other = f.fixture.home.join("users/1/orgs/other/ctx");
    std::fs::create_dir_all(other.join("parent/content")).unwrap();
    std::fs::write(
        other.join("org.yml"),
        "slug: other/ctx\ndisplay_name: Other\ncreated_at: '2026-01-01T00:00:00Z'\n",
    )
    .unwrap();
    std::fs::write(other.join("teams.yml"), "teams:\n  - name: parent\n").unwrap();
    let other_file = other.join("parent/content/private.md");
    std::fs::write(&other_file, "other-org-content").unwrap();
    tauri::async_runtime::block_on(async {
        let read = |path: PathBuf| {
            read_file_snapshot_for(
                f.app.handle().clone(),
                path.to_string_lossy().into(),
                None,
                f.fixture.scope.clone(),
            )
        };
        assert_eq!(
            read(denied).await.unwrap_err(),
            read(missing).await.unwrap_err()
        );
        let result = read(shared).await.unwrap();
        assert_eq!(result["text"], "parent-shared.md-bytes");
        // Another org's file reads as missing, so the error says nothing about
        // whether it exists.
        assert_eq!(
            read(other_file).await.unwrap_err(),
            read(other.join("parent/content/absent.md"))
                .await
                .unwrap_err()
        );
        assert_eq!(
            read(other.join("parent/content/absent.md"))
                .await
                .unwrap_err(),
            read(f.fixture.path("parent", "content/missing.md"))
                .await
                .unwrap_err()
        );
        assert_eq!(
            read(f.fixture.path("sibling", "content/secret.md"))
                .await
                .unwrap()["text"],
            "sibling-secret.md-bytes"
        );
    });
}

#[test]
fn workspace_reader_uses_host_frame_and_filters_adjacent_parent_files() {
    use tauri::Manager;
    let f = AppFixture::new();
    let page = f
        .fixture
        .write("parent", "content/board.html", "<title>Board</title>");
    let frame = f.frame(&page, "workspace");
    f.app
        .state::<crate::mcp::state::ActiveTeamState>()
        .update(crate::mcp::state::ActiveTeam {
            org_slug: "acme/ctx".into(),
            team_name: "parent".into(),
        });
    let read = |path: &str| {
        tauri::async_runtime::block_on(read_workspace_file(
            f.app.handle().clone(),
            page.display().to_string(),
            path.into(),
            vec!["md".into(), "html".into()],
            Some(frame.frame_id.clone()),
        ))
    };
    assert_eq!(
        read("secret.md").unwrap_err(),
        read("missing.md").unwrap_err()
    );
    assert_eq!(
        read("shared.md").unwrap().content.unwrap(),
        "parent-shared.md-bytes"
    );
    let rows = serde_json::to_value(read("./").unwrap())
        .unwrap()
        .to_string();
    assert!(rows.contains("shared.md"));
    assert!(!rows.contains("secret.md"));
    assert!(!rows.contains("board.html"));
}

#[test]
fn main_window_reads_another_teams_content_with_one_team_active() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let secret = f.fixture.path("parent", "content/secret.md");
    // The active team (child) is not shown its parent's unshared file...
    assert_eq!(
        validate_context_path(&secret, app),
        validate_context_path(&f.fixture.path("parent", "content/missing.md"), app)
    );
    // ...but the main window reads and lists it as the person, through the
    // owning team's scope: the editor reader and the pipeline scanner's gate.
    assert_eq!(
        editor_read_fs(app).read(&secret).unwrap(),
        "parent-secret.md-bytes"
    );
    let rows = editor_read_fs(app)
        .list(&f.fixture.path("parent", "content"))
        .unwrap();
    assert!(rows.iter().any(|row| row.name == "secret.md"));
    let content = f.fixture.path("parent", "content");
    assert_eq!(
        validate_main_window_read_path_owned(&content.to_string_lossy(), app).unwrap(),
        content
    );
    assert!(validate_main_window_read_path_owned(&secret.to_string_lossy(), app).is_ok());
}

#[test]
fn frames_and_mcp_keep_the_active_teams_scope() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let secret = f.fixture.path("parent", "content/secret.md");
    let missing = f.fixture.path("parent", "content/missing.md");
    // frames.rs gates a frame's document and content root with validate_context_path.
    assert_eq!(
        validate_context_path(&secret, app),
        validate_context_path(&missing, app)
    );
    let page = f
        .fixture
        .write("child", "content/board.html", "<title>Board</title>");
    let frame = f.frame(&page, "workspace");
    let scope = crate::context_repo::caller_scope::for_page(
        app,
        Some(&page.to_string_lossy()),
        Some(&frame.frame_id),
    )
    .unwrap();
    tauri::async_runtime::block_on(async {
        let read = |path: &PathBuf| {
            read_file_snapshot_for(
                app.clone(),
                path.to_string_lossy().into(),
                None,
                scope.clone(),
            )
        };
        assert_eq!(
            read(&secret).await.unwrap_err(),
            read(&missing).await.unwrap_err()
        );
        // MCP's read_content_file: file_surface "read" with the session's team scope.
        f.app.manage(f.fixture.service());
        let mcp = |path: &PathBuf| {
            crate::commands::file_surface::call_for(
                app.clone(),
                "read",
                serde_json::json!({ "path": path }),
                None,
                f.fixture.scope.clone(),
            )
        };
        assert_eq!(
            mcp(&secret).await.unwrap_err(),
            mcp(&missing).await.unwrap_err()
        );
        assert_eq!(
            mcp(&f.fixture.path("parent", "content/shared.md"))
                .await
                .unwrap()["text"],
            "parent-shared.md-bytes"
        );
    });
}

#[test]
fn main_window_reads_refuse_paths_outside_every_root() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let outside = f
        .fixture
        .temp
        .path()
        .canonicalize()
        .unwrap()
        .join("outside.md");
    std::fs::write(&outside, "outside-bytes").unwrap();
    let escape = f
        .fixture
        .path("parent", "content/../../../../../../../../outside.md");
    assert_eq!(
        crate::context_repo::inheritance::normalize(&escape),
        outside
    );
    for path in [&outside, &escape] {
        assert!(editor_read_fs(app).read(path).is_err(), "{path:?}");
        assert!(
            validate_main_window_read_path_owned(&path.to_string_lossy(), app).is_err(),
            "{path:?}"
        );
    }
}

#[test]
fn main_window_reads_keep_another_profiles_org_hidden() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let other = f.fixture.home.join("users/2/orgs/zeta/ctx");
    std::fs::create_dir_all(other.join("ops/content")).unwrap();
    std::fs::write(
        other.join("org.yml"),
        "slug: zeta/ctx\ndisplay_name: Zeta\ncreated_at: '2026-01-01T00:00:00Z'\n",
    )
    .unwrap();
    std::fs::write(other.join("teams.yml"), "teams:\n  - name: ops\n").unwrap();
    let plan = other.join("ops/content/plan.md");
    std::fs::write(&plan, "zeta-plan-bytes").unwrap();
    assert!(editor_read_fs(app).read(&plan).is_err());
    assert!(validate_main_window_read_path_owned(&plan.to_string_lossy(), app).is_err());
}

#[cfg(unix)]
#[test]
fn main_window_reads_refuse_a_link_out_and_follow_a_link_inside() {
    use std::os::unix::fs::symlink;
    let f = AppFixture::new();
    let app = f.app.handle();
    let temp = f.fixture.temp.path().canonicalize().unwrap();
    std::fs::write(temp.join("outside.md"), "outside-bytes").unwrap();
    std::fs::create_dir(temp.join("outside-dir")).unwrap();
    std::fs::write(temp.join("outside-dir/inner.md"), "inner-bytes").unwrap();
    let content = f.fixture.path("parent", "content");
    symlink(temp.join("outside.md"), content.join("link-out.md")).unwrap();
    symlink(temp.join("outside-dir"), content.join("dir-out")).unwrap();
    symlink(
        f.fixture.path("sibling", "content/secret.md"),
        content.join("link-in.md"),
    )
    .unwrap();
    for path in [
        content.join("link-out.md"),
        content.join("dir-out/inner.md"),
        content.join("dir-out/not-yet.md"),
    ] {
        assert!(editor_read_fs(app).read(&path).is_err(), "{path:?}");
        assert!(
            validate_main_window_read_path_owned(&path.to_string_lossy(), app).is_err(),
            "{path:?}"
        );
    }
    assert!(editor_read_fs(app).list(&content.join("dir-out")).is_err());
    assert_eq!(
        editor_read_fs(app)
            .read(&content.join("link-in.md"))
            .unwrap(),
        "sibling-secret.md-bytes"
    );
}

fn write(path: &Path, content: &str) -> PathBuf {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
    path.to_path_buf()
}

/// A clone of the fixture's org at `to`: its org files and each team's files.
fn copy_org(from: &Path, to: &Path) {
    for entry in walkdir::WalkDir::new(from).into_iter().flatten() {
        let rel = entry.path().strip_prefix(from).unwrap();
        if entry.file_type().is_file() && !rel.starts_with(".git") {
            write(&to.join(rel), &std::fs::read_to_string(entry.path()).unwrap());
        }
    }
}

fn main_window_refuses(app: &tauri::AppHandle<tauri::test::MockRuntime>, path: &Path) {
    assert!(editor_read_fs(app).read(path).is_err(), "{path:?}");
    assert!(
        validate_main_window_read_path_owned(&path.to_string_lossy(), app).is_err(),
        "{path:?}"
    );
}

fn story_worktree(f: &AppFixture, principal: u64, root: &Path) {
    crate::install::worktree_index::write_record(
        &f.fixture.home,
        &crate::domain::Principal::from(principal),
        &crate::install::worktree_index::WorktreeStoryRecord::new(
            root,
            "acme/ctx",
            crate::domain::SourceRepoSlug::new("acme", "api").unwrap(),
            "ST-1",
            f.fixture.path("child", "content/stories/ST-1.md"),
        ),
    )
    .unwrap();
}

#[test]
fn main_window_reads_refuse_another_profiles_tree_by_direct_path() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let other = f.fixture.home.join("users/2");
    // A non-org file in another profile's tree.
    let account = write(&other.join("profile-notes.md"), "other-profile-bytes");
    main_window_refuses(app, &account);
    // The pipeline scanner pointed at another profile's whole tree.
    main_window_refuses(app, &other);
    assert!(editor_read_fs(app).list(&other).is_err());
    // Another profile's scratch space for the active org's slug.
    let (space, _) = crate::context_repo::scratch_space::ensure_org_space(
        &f.fixture.home,
        &crate::domain::Principal::from(2u64),
        "acme/ctx",
    )
    .unwrap();
    main_window_refuses(app, &write(&space.content_dir().join("notes.md"), "notes"));
    // Another profile's code worktree.
    let worktree = f.fixture.temp.path().canonicalize().unwrap().join("wt-other");
    let source = write(&worktree.join("src/main.rs"), "fn main() {}");
    story_worktree(&f, 2, &worktree);
    main_window_refuses(app, &source);
    main_window_refuses(app, &worktree);
}

#[test]
fn another_profiles_clone_of_the_same_org_is_refused() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let clone = f.fixture.home.join("users/2/orgs/acme/ctx");
    copy_org(&f.fixture.root, &clone);
    let theirs = clone.join("child/content/secret.md");
    let missing = clone.join("child/content/absent.md");
    // The active team's scope, which frames and MCP read with.
    assert_eq!(f.fixture.scope.existing(&theirs), f.fixture.scope.existing(&missing));
    assert_eq!(
        validate_context_path(&theirs, app),
        validate_context_path(&missing, app)
    );
    main_window_refuses(app, &theirs);
    #[cfg(unix)]
    {
        let link = f.fixture.path("child", "content/theirs.md");
        std::os::unix::fs::symlink(&theirs, &link).unwrap();
        assert_eq!(f.fixture.scope.existing(&link), f.fixture.scope.existing(&missing));
        main_window_refuses(app, &link);
    }
}

#[test]
fn main_window_reads_its_own_scratch_and_worktrees() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let principal = crate::domain::Principal::from(1u64);
    // The profile's scratch space for the org.
    let (space, _) =
        crate::context_repo::scratch_space::ensure_org_space(&f.fixture.home, &principal, "acme/ctx")
            .unwrap();
    let notes = write(&space.content_dir().join("notes.md"), "scratch-notes");
    assert_eq!(editor_read_fs(app).read(&notes).unwrap(), "scratch-notes");
    assert!(validate_main_window_read_path_owned(&notes.to_string_lossy(), app).is_ok());
    #[cfg(unix)]
    {
        // A link in the org's clone into the org's own scratch space is followed.
        let link = f.fixture.path("child", "content/scratch-notes.md");
        std::os::unix::fs::symlink(&notes, &link).unwrap();
        assert_eq!(editor_read_fs(app).read(&link).unwrap(), "scratch-notes");
    }
    // A context worktree of the org, read with the owning team's scope.
    let checkout = f
        .fixture
        .home
        .join("users/1/context-worktrees/acme/ctx/child/sprint");
    copy_org(&f.fixture.root, &checkout);
    crate::install::worktree_index::write_context_record(
        &f.fixture.home,
        &principal,
        &crate::install::worktree_index::ContextWorktreeRecord {
            owner: None,
            extras: Default::default(),
            schema_version: crate::install::worktree_index::SCHEMA_VERSION,
            kind: "context".into(),
            id: "sprint-child".into(),
            org: "acme/ctx".into(),
            team: "child".into(),
            name: "Sprint".into(),
            branch: "cs/child/sprint".into(),
            base_sha: "0".repeat(40),
            root: checkout.clone(),
            launch_cwd: checkout.join("child/content"),
            created_at: 1,
            last_used_at: 1,
            work_item: None,
        },
    )
    .unwrap();
    let secret = checkout.join("parent/content/secret.md");
    assert_eq!(editor_read_fs(app).read(&secret).unwrap(), "parent-secret.md-bytes");
    let content = checkout.join("parent/content");
    assert!(validate_main_window_read_path_owned(&content.to_string_lossy(), app).is_ok());
    assert!(editor_read_fs(app)
        .list(&content)
        .unwrap()
        .iter()
        .any(|row| row.name == "secret.md"));
    // The profile's own code worktree.
    let worktree = f.fixture.temp.path().canonicalize().unwrap().join("wt-own");
    let source = write(&worktree.join("src/main.rs"), "fn main() {}");
    story_worktree(&f, 1, &worktree);
    assert_eq!(editor_read_fs(app).read(&source).unwrap(), "fn main() {}");
    assert!(editor_read_fs(app).list(&worktree).is_ok());
}

#[test]
fn a_pane_window_reads_as_the_main_window_does() {
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
    use tauri::webview::InvokeRequest;
    use tauri::WebviewWindowBuilder;
    let f = AppFixture::new();
    let app = mock_builder()
        .manage(crate::commands::local_profile::LocalProfileState::for_test(
            &f.fixture.home,
            1,
            crate::commands::local_profile::MachineOwner::Local {
                id: uuid::Uuid::new_v4().to_string(),
            },
        ))
        .manage(crate::commands::watch::WatcherState::default())
        .manage(crate::mcp::state::ActiveTeamState::default())
        .invoke_handler(crate::shared::invoke_stats::counted(
            tauri::generate_handler![read_file],
        ))
        .build(mock_context(noop_assets()))
        .unwrap();
    app.state::<crate::mcp::state::ActiveTeamState>()
        .update(crate::mcp::state::ActiveTeam {
            org_slug: "acme/ctx".into(),
            team_name: "child".into(),
        });
    let main = WebviewWindowBuilder::new(&app, crate::windows::MAIN_LABEL, Default::default())
        .build()
        .unwrap();
    let pane = WebviewWindowBuilder::new(&app, "pane-x", Default::default())
        .build()
        .unwrap();
    let read = |window: &tauri::WebviewWindow<tauri::test::MockRuntime>, path: PathBuf| {
        get_ipc_response(
            window,
            InvokeRequest {
                cmd: "read_file".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::Json(serde_json::json!({ "path": path })),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<String>().unwrap())
    };
    // The active team (child) is not shared its parent's secret; both windows read it
    // as the person, through the owning team's scope, and both refuse another profile.
    let secret = f.fixture.path("parent", "content/secret.md");
    let other = write(&f.fixture.home.join("users/2/notes.md"), "other");
    for window in [&main, &pane] {
        assert_eq!(read(window, secret.clone()).unwrap(), "parent-secret.md-bytes");
        assert!(read(window, other.clone()).is_err());
    }
}
