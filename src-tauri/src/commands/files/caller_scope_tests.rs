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
            write(
                &to.join(rel),
                &std::fs::read_to_string(entry.path()).unwrap(),
            );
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
    let worktree = f
        .fixture
        .temp
        .path()
        .canonicalize()
        .unwrap()
        .join("wt-other");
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
    assert_eq!(
        f.fixture.scope.existing(&theirs),
        f.fixture.scope.existing(&missing)
    );
    assert_eq!(
        validate_context_path(&theirs, app),
        validate_context_path(&missing, app)
    );
    main_window_refuses(app, &theirs);
    #[cfg(unix)]
    {
        let link = f.fixture.path("child", "content/theirs.md");
        std::os::unix::fs::symlink(&theirs, &link).unwrap();
        assert_eq!(
            f.fixture.scope.existing(&link),
            f.fixture.scope.existing(&missing)
        );
        main_window_refuses(app, &link);
    }
}

#[test]
fn main_window_reads_its_own_scratch_and_worktrees() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let principal = crate::domain::Principal::from(1u64);
    // The profile's scratch space for the org.
    let (space, _) = crate::context_repo::scratch_space::ensure_org_space(
        &f.fixture.home,
        &principal,
        "acme/ctx",
    )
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
    assert_eq!(
        editor_read_fs(app).read(&secret).unwrap(),
        "parent-secret.md-bytes"
    );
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
        assert_eq!(
            read(window, secret.clone()).unwrap(),
            "parent-secret.md-bytes"
        );
        assert!(read(window, other.clone()).is_err());
    }
}

/// `cmd` invoked from `window` with `args`, its JSON answer or error.
fn invoke(
    window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, serde_json::Value> {
    use tauri::test::{get_ipc_response, INVOKE_KEY};
    get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
            body: tauri::ipc::InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(|body| body.deserialize::<serde_json::Value>().unwrap())
}

#[test]
fn the_scanner_commands_read_with_the_owning_teams_scope() {
    use tauri::test::{mock_builder, mock_context, noop_assets};
    let f = AppFixture::new();
    let app = mock_builder()
        .manage(crate::commands::local_profile::LocalProfileState::for_test(
            &f.fixture.home,
            1,
            crate::commands::local_profile::MachineOwner::Local {
                id: uuid::Uuid::new_v4().to_string(),
            },
        ))
        .manage(crate::mcp::state::ActiveTeamState::default())
        .invoke_handler(tauri::generate_handler![
            crate::commands::pipeline_scanner::scan_pipeline_tree,
            crate::commands::pipeline_scanner::get_story_details,
            crate::commands::pipeline_scanner::read_epic_repos,
            crate::commands::pipeline_scanner::find_nearest_valid_scope
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    app.state::<crate::mcp::state::ActiveTeamState>()
        .update(crate::mcp::state::ActiveTeam {
            org_slug: "acme/ctx".into(),
            team_name: "child".into(),
        });
    let main =
        tauri::WebviewWindowBuilder::new(&app, crate::windows::MAIN_LABEL, Default::default())
            .build()
            .unwrap();
    // The active team (child) is not shared its parent's secret or content root; the
    // scanner reads them as the person, and refuses another profile's tree.
    let secret = f.fixture.path("parent", "content/secret.md");
    let content = f.fixture.path("parent", "content");
    let other = f.fixture.home.join("users/2/orgs/acme/ctx");
    copy_org(&f.fixture.root, &other);
    let theirs = other.join("parent/content");
    let story = |path: &Path| {
        invoke(
            &main,
            "get_story_details",
            serde_json::json!({ "filePath": path }),
        )
    };
    let epic = |path: &Path| {
        invoke(
            &main,
            "read_epic_repos",
            serde_json::json!({ "epicFilePath": path }),
        )
    };
    let scope = |path: &Path| {
        invoke(
            &main,
            "find_nearest_valid_scope",
            serde_json::json!({ "teamContentPath": path, "pipelineRoot": "", "scopePath": "" }),
        )
    };
    let scan = |path: &Path| {
        invoke(
            &main,
            "scan_pipeline_tree",
            serde_json::json!({
                "teamContentPath": path, "pipelineRoot": "", "scopePath": "", "mainDoc": ""
            }),
        )
    };
    assert!(story(&secret).is_ok());
    assert!(epic(&secret).is_ok());
    assert!(scope(&content).is_ok());
    assert!(scan(&content).is_ok());
    assert!(story(&theirs.join("secret.md")).is_err());
    assert!(epic(&theirs.join("secret.md")).is_err());
    assert!(scope(&theirs).is_err());
    assert!(scan(&theirs).is_err());
}

#[test]
fn main_window_reads_its_own_workspace_dirs() {
    use crate::context_repo::{
        path_to_branch_workspace, path_to_epic_workspace, path_to_worker_workspace,
    };
    let f = AppFixture::new();
    let app = f.app.handle();
    let home = &f.fixture.home;
    let repo = crate::domain::SourceRepoSlug::new("acme", "api").unwrap();
    let workspaces = |principal: u64| {
        let principal = crate::domain::Principal::from(principal);
        [
            path_to_epic_workspace(home, &principal, "acme/ctx", "EP-1").join("acme/api"),
            path_to_branch_workspace(home, &principal, "acme/ctx", &repo, "feat-x"),
            path_to_worker_workspace(home, &principal, "acme/ctx", "child", "ops"),
        ]
    };
    for (own, theirs) in workspaces(1).into_iter().zip(workspaces(2)) {
        // The worktree editor lists the workspace and reads its files.
        let source = write(&own.join("src/main.rs"), "fn main() {}");
        assert_eq!(editor_read_fs(app).read(&source).unwrap(), "fn main() {}");
        assert!(editor_read_fs(app)
            .list(&own)
            .unwrap()
            .iter()
            .any(|row| row.name == "src"));
        // Another profile's workspace of the same kind is refused.
        main_window_refuses(app, &write(&theirs.join("src/main.rs"), "fn main() {}"));
        #[cfg(unix)]
        {
            // A link in the workspace out of it is refused.
            let link = own.join("profile-notes.md");
            let notes = write(&home.join("users/1/profile-notes.md"), "notes");
            std::os::unix::fs::symlink(&notes, &link).unwrap();
            main_window_refuses(app, &link);
        }
    }
    // The rest of the profile's own tree stays refused.
    main_window_refuses(
        app,
        &write(&home.join("users/1/attachments.yml"), "attachments: {}\n"),
    );
}

#[test]
fn an_in_repo_link_to_a_profiles_tree_is_refused() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let content = f.fixture.path("parent", "content");
    for uid in ["1", "2"] {
        let tree = f.fixture.home.join("users").join(uid);
        write(&tree.join("profile-notes.md"), "profile-bytes");
        #[cfg(unix)]
        {
            let link = content.join(format!("profile-{uid}"));
            std::os::unix::fs::symlink(&tree, &link).unwrap();
            main_window_refuses(app, &link.join("profile-notes.md"));
            assert!(editor_read_fs(app).list(&link).is_err());
        }
    }
}

/// A copy of the fixture's org at `to`, named `slug` in its org.yml.
fn org_named(f: &AppFixture, to: &Path, slug: &str) -> PathBuf {
    copy_org(&f.fixture.root, to);
    write(
        &to.join("org.yml"),
        &format!("slug: {slug}\ndisplay_name: Org\ncreated_at: '2026-01-01T00:00:00Z'\n"),
    )
}

/// `checkout`, a git checkout, attached by `principal`.
fn attach(f: &AppFixture, principal: u64, checkout: &Path) {
    git2::Repository::init(checkout).unwrap();
    crate::context_repo::context_attachments::attach(
        &f.fixture.home,
        &crate::domain::Principal::from(principal),
        checkout,
    )
    .unwrap();
}

#[test]
fn main_window_reads_keep_other_roots_and_profiles_bounded() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let principal = crate::domain::Principal::from(1u64);
    let temp = f.fixture.temp.path().canonicalize().unwrap();
    // Another profile's attachment, of this org's slug.
    let theirs = temp.join("their-checkout");
    org_named(&f, &theirs, "acme/ctx");
    attach(&f, 2, &theirs);
    main_window_refuses(app, &theirs.join("child/content/secret.md"));
    main_window_refuses(app, &theirs.join("parent/content/shared.md"));
    // The profile's own attachment of another org reads with that org's owner scope,
    // which the active team's scope (frames and MCP) does not have.
    let beta = temp.join("beta-checkout");
    org_named(&f, &beta, "beta/ctx");
    attach(&f, 1, &beta);
    let secret = beta.join("parent/content/secret.md");
    assert!(validate_context_path(&secret, app).is_err());
    assert_eq!(
        editor_read_fs(app).read(&secret).unwrap(),
        "parent-secret.md-bytes"
    );
    assert!(validate_main_window_read_path_owned(&secret.to_string_lossy(), app).is_ok());
    // A link from the org into a scratch team or an attachment is refused.
    let (space, _) = crate::context_repo::scratch_space::ensure_org_space(
        &f.fixture.home,
        &principal,
        "zeta/ctx",
    )
    .unwrap();
    let scratch = write(&space.content_dir().join("notes.md"), "zeta-scratch");
    #[cfg(unix)]
    {
        let content = f.fixture.path("child", "content");
        for (name, target) in [("zeta-scratch.md", scratch), ("beta.md", secret)] {
            let link = content.join(name);
            std::os::unix::fs::symlink(&target, &link).unwrap();
            main_window_refuses(app, &link);
        }
    }
}

#[test]
fn main_window_reads_another_org_of_the_profile_with_owner_scope() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let zeta = f.fixture.home.join("users/1/orgs/zeta/ctx");
    org_named(&f, &zeta, "zeta/ctx");
    let secret = zeta.join("parent/content/secret.md");
    // Frames and MCP keep the active team's scope; the main window reads as the person.
    assert!(validate_context_path(&secret, app).is_err());
    assert_eq!(
        editor_read_fs(app).read(&secret).unwrap(),
        "parent-secret.md-bytes"
    );
    assert!(validate_main_window_read_path_owned(&secret.to_string_lossy(), app).is_ok());
    #[cfg(unix)]
    {
        // The profile's org roots count as one root: a link from one into another reads.
        let link = f.fixture.path("child", "content/zeta.md");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        assert_eq!(
            editor_read_fs(app).read(&link).unwrap(),
            "parent-secret.md-bytes"
        );
        assert!(validate_main_window_read_path_owned(&link.to_string_lossy(), app).is_ok());
        let dir = f.fixture.path("child", "content/zeta-parent");
        std::os::unix::fs::symlink(zeta.join("parent/content"), &dir).unwrap();
        assert!(editor_read_fs(app)
            .list(&dir)
            .unwrap()
            .iter()
            .any(|row| row.name == "secret.md"));
    }
}

#[cfg(unix)]
#[test]
fn main_window_reads_through_a_symlinked_home() {
    use std::os::unix::fs::symlink;
    let f = AppFixture::new();
    let app = f.app.handle();
    let temp = f.fixture.temp.path().canonicalize().unwrap();
    let alias = temp.join("alias");
    std::fs::create_dir(&alias).unwrap();
    symlink(&f.fixture.home, alias.join(".codesense")).unwrap();
    // AppFixture restores HOME when it drops.
    std::env::set_var("HOME", &alias);
    let linked = alias.join(".codesense/users/1/orgs/acme/ctx");
    for root in [&linked, &f.fixture.root] {
        assert_eq!(
            editor_read_fs(app)
                .read(&root.join("parent/content/secret.md"))
                .unwrap(),
            "parent-secret.md-bytes"
        );
    }
    let other = alias.join(".codesense/users/2/orgs/acme/ctx");
    copy_org(&f.fixture.root, &other);
    main_window_refuses(app, &other.join("parent/content/secret.md"));
}

#[cfg(unix)]
#[test]
fn main_window_reads_through_a_symlinked_org_root() {
    use std::os::unix::fs::symlink;
    let f = AppFixture::new();
    let app = f.app.handle();
    let temp = f.fixture.temp.path().canonicalize().unwrap();
    let real = temp.join("real-ctx");
    std::fs::rename(&f.fixture.root, &real).unwrap();
    symlink(&real, &f.fixture.root).unwrap();
    let secret = f.fixture.path("parent", "content/secret.md");
    assert_eq!(
        editor_read_fs(app).read(&secret).unwrap(),
        "parent-secret.md-bytes"
    );
    assert!(validate_main_window_read_path_owned(&secret.to_string_lossy(), app).is_ok());
    // A managed org root linked into another profile's tree is refused.
    let theirs = f.fixture.home.join("users/2/orgs/zeta/ctx");
    org_named(&f, &theirs, "zeta/ctx");
    let zeta = f.fixture.home.join("users/1/orgs/zeta/ctx");
    std::fs::create_dir_all(zeta.parent().unwrap()).unwrap();
    symlink(&theirs, &zeta).unwrap();
    main_window_refuses(app, &zeta.join("parent/content/secret.md"));
}

#[cfg(unix)]
#[test]
fn main_window_reads_through_a_symlinked_worktree_root() {
    let f = AppFixture::new();
    let app = f.app.handle();
    let temp = f.fixture.temp.path().canonicalize().unwrap();
    let real = temp.join("wt-real");
    write(&real.join("src/main.rs"), "fn main() {}");
    let link = temp.join("wt-link");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    story_worktree(&f, 1, &link);
    assert_eq!(
        editor_read_fs(app).read(&link.join("src/main.rs")).unwrap(),
        "fn main() {}"
    );
    assert!(editor_read_fs(app).list(&link).is_ok());
}

#[cfg(unix)]
#[test]
fn a_link_from_one_own_org_to_another_own_org_root_reads() {
    use std::os::unix::fs::symlink;
    let f = AppFixture::new();
    let app = f.app.handle();
    let zeta = f.fixture.home.join("users/1/orgs/zeta/ctx");
    org_named(&f, &zeta, "zeta/ctx");
    // The link holds an org.yml, so it names an org of its own; the bound is still the
    // profile's org that the path is spelled in.
    let link = f.fixture.path("child", "content/zeta-root");
    symlink(&zeta, &link).unwrap();
    let secret = link.join("parent/content/secret.md");
    assert_eq!(
        editor_read_fs(app).read(&secret).unwrap(),
        "parent-secret.md-bytes"
    );
    assert!(validate_main_window_read_path_owned(&secret.to_string_lossy(), app).is_ok());
    // The same link to another profile's org root is refused.
    let theirs = f.fixture.home.join("users/2/orgs/zeta/ctx");
    org_named(&f, &theirs, "zeta/ctx");
    let link = f.fixture.path("child", "content/their-zeta-root");
    symlink(&theirs, &link).unwrap();
    main_window_refuses(app, &link.join("parent/content/secret.md"));
}

#[cfg(unix)]
#[test]
fn the_read_root_bound_names_scratch_by_place_and_keeps_workspace_links_out() {
    use std::os::unix::fs::symlink;
    let f = AppFixture::new();
    let app = f.app.handle();
    let home = &f.fixture.home;
    let principal = crate::domain::Principal::from(1u64);
    // An org at `orgs/acme/zeta` whose org.yml names another slug.
    let zeta = home.join("users/1/orgs/acme/zeta");
    org_named(&f, &zeta, "zeta/ctx");
    let scratch = |slug: &str| {
        let (space, _) =
            crate::context_repo::scratch_space::ensure_org_space(home, &principal, slug).unwrap();
        write(&space.content_dir().join("notes.md"), slug)
    };
    // A link into the scratch of the slug where the org sits is followed; one into the
    // scratch its org.yml names is not.
    let by_place = zeta.join("child/content/by-place.md");
    symlink(scratch("acme/zeta"), &by_place).unwrap();
    assert!(resolves_inside_a_read_root(&by_place, app));
    let by_yml = zeta.join("child/content/by-yml.md");
    symlink(scratch("zeta/ctx"), &by_yml).unwrap();
    assert!(!resolves_inside_a_read_root(&by_yml, app));
    // A link from an org into the profile's `_epic/` is refused.
    let epic = home.join("users/1").join(crate::context_repo::EPIC_DIR);
    let plan = write(&epic.join("acme/ctx/EP-1/plan.md"), "epic-plan");
    let into_epic = f.fixture.path("child", "content/epic-plan.md");
    symlink(&plan, &into_epic).unwrap();
    assert!(!resolves_inside_a_read_root(&into_epic, app));
    // So is a path in `_epic/` when `_epic` itself is a link.
    let elsewhere = f.fixture.temp.path().canonicalize().unwrap().join("epic");
    std::fs::rename(&epic, &elsewhere).unwrap();
    symlink(&elsewhere, &epic).unwrap();
    assert!(!resolves_inside_a_read_root(
        &epic.join("acme/ctx/EP-1/plan.md"),
        app
    ));
}

#[test]
fn a_file_the_person_opened_outside_every_context_reads_only_in_the_main_window() {
    let f = AppFixture::new();
    let outside = tempfile::tempdir().unwrap();
    let opened = outside.path().join("downloaded.md");
    std::fs::write(&opened, "opened-from-finder").unwrap();
    let neighbour = outside.path().join("neighbour.md");
    std::fs::write(&neighbour, "not-opened").unwrap();
    // Before the person opens it, nothing reads it.
    assert!(editor_read_fs(f.app.handle()).read(&opened).is_err());
    crate::commands::person_opens::grant(&opened).unwrap();
    // The main window's reader reads the opened file, and only that one: not its folder or a
    // neighbour.
    assert_eq!(
        editor_read_fs(f.app.handle()).read(&opened).unwrap(),
        "opened-from-finder"
    );
    assert!(editor_read_fs(f.app.handle()).read(&neighbour).is_err());
    assert!(editor_read_fs(f.app.handle()).list(outside.path()).is_err());
    // The scoped reader agent and page file tools use never admits it.
    assert!(editor_read_fs_for(f.app.handle(), f.fixture.scope.clone())
        .admit(&opened)
        .is_err());
    tauri::async_runtime::block_on(async {
        assert!(read_file_snapshot_for(
            f.app.handle().clone(),
            opened.to_string_lossy().into(),
            None,
            f.fixture.scope.clone(),
        )
        .await
        .is_err());
    });
}
