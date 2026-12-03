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
