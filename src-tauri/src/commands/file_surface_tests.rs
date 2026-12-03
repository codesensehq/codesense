// SPDX-License-Identifier: MIT
use super::*;
use crate::perf_support::shaped_tree::settle;
#[test]
fn inherited_listing_and_reads_use_the_sharing_gate() {
    use crate::context_repo::inheritance::team_view;
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    std::fs::remove_file(root.join("child/content/shared.md")).unwrap();
    let view = team_view(&root, "acme/ctx", "child");
    let access = ContentAccess::new(
        view.own_content().own_path().unwrap().into(),
        Some(view),
        crate::context_repo::caller_scope::CallerScope::Human,
    );
    let rows = access.list_rows(None).unwrap();
    let shared = rows.iter().find(|r| r["name"] == "shared.md").unwrap();
    assert_eq!(shared["inheritedFrom"], "parent");
    assert!(access
        .admits_path(Path::new(shared["path"].as_str().unwrap()))
        .is_ok());
    for path in [
        root.join("parent/content/secret.md"),
        root.join("sibling/content/shared.md"),
        root.join("parent/content/missing.md"),
    ] {
        assert_eq!(access.admits_path(&path).unwrap_err(), NOT_FOUND);
    }
}

#[test]
fn selecting_an_ancestor_keeps_the_callers_view_at_the_same_boundary() {
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    let view = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "child");
    let parent = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "parent");
    let access = ContentAccess::new(
        parent.own_content().own_path().unwrap().into(),
        Some(view),
        crate::context_repo::caller_scope::CallerScope::Human,
    );
    let rows = access.list_rows(None).unwrap();
    assert!(rows.iter().any(|r| r["name"] == "shared.md"));
    assert!(!rows.iter().any(|r| r["name"] == "secret.md"));
    assert_eq!(
        access
            .admits_path(&access.own.join("secret.md"))
            .unwrap_err(),
        NOT_FOUND
    );
}

#[test]
fn missing_own_reads_have_the_same_not_found_response_as_denied_paths() {
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    let view = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "child");
    let own = view.own_content().own_path().unwrap().to_path_buf();
    let access = ContentAccess::new(
        own.clone(),
        Some(view),
        crate::context_repo::caller_scope::CallerScope::Human,
    );
    assert_eq!(
        access.admits_path(&own.join("absent.md")).unwrap_err(),
        NOT_FOUND
    );
    assert_eq!(
        access
            .admits_path(&root.join("parent/content/secret.md"))
            .unwrap_err(),
        NOT_FOUND
    );
}

#[test]
fn selected_parent_lists_filter_directories_before_summaries_and_winners() {
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    for (relative, text) in [
        ("parent/content/hidden-dir/hidden.md", "hidden"),
        ("parent/content/shared-dir/shared.md", "shared"),
    ] {
        let path = root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    std::fs::write(
        root.join("parent/config/sharing.yml"),
        "share:\n  - content/shared.md\n  - content/shared-dir/shared.md\n",
    )
    .unwrap();
    let child = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "child");
    let parent = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "parent");
    let access = ContentAccess::new(
        parent.own_content().own_path().unwrap().into(),
        Some(parent),
        crate::context_repo::caller_scope::CallerScope::Team(child),
    );
    let rows = access.list_rows(None).unwrap();
    assert!(rows.iter().any(|r| r["name"] == "shared-dir"));
    assert!(!rows.iter().any(|r| r["name"] == "hidden-dir"));
    assert_eq!(
        access.list_rows(Some("hidden-dir")).unwrap(),
        access.list_rows(Some("absent-dir")).unwrap()
    );
    assert_eq!(
        access.list_rows(Some("shared-dir")).unwrap()[0]["name"],
        "shared.md"
    );
}

#[test]
fn rename_tints_admit_sources_before_exposing_old_names() {
    for old_shared in [false, true] {
        let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
        let old = if old_shared {
            "old-shared.md"
        } else {
            "secret.md"
        };
        std::fs::write(root.join("parent/content").join(old), "identical bytes").unwrap();
        std::fs::write(root.join("parent/content/extra.md"), "shared control").unwrap();
        std::fs::write(
            root.join("parent/config/sharing.yml"),
            "share:\n  - content/shared.md\n  - content/old-shared.md\n  - content/extra.md\n",
        )
        .unwrap();
        let repo = git2::Repository::init(&root).unwrap();
        let mut index = repo.index().unwrap();
        index
            .add_path(&PathBuf::from("parent/content").join(old))
            .unwrap();
        index.write().unwrap();
        let tree = index.write_tree().unwrap();
        let tree = repo.find_tree(tree).unwrap();
        let sig = git2::Signature::now("Test", "test@example.test").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[])
            .unwrap();
        std::fs::remove_file(root.join("parent/content/shared.md")).unwrap();
        std::fs::rename(
            root.join("parent/content").join(old),
            root.join("parent/content/shared.md"),
        )
        .unwrap();
        index
            .remove_path(&PathBuf::from("parent/content").join(old))
            .unwrap();
        index
            .add_path(Path::new("parent/content/shared.md"))
            .unwrap();
        index.write().unwrap();
        let child = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "child");
        let parent = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "parent");
        let access = ContentAccess::new(
            parent.own_content().own_path().unwrap().into(),
            Some(parent),
            crate::context_repo::caller_scope::CallerScope::Team(child),
        );
        let mut rows = access.list_rows(None).unwrap();
        let shared = rows.iter_mut().find(|r| r["name"] == "shared.md").unwrap();
        assert_eq!(
            shared["gitState"],
            if old_shared { "renamed" } else { "added" }
        );
        assert_eq!(
            shared.get("oldName").and_then(Value::as_str),
            old_shared.then_some(old)
        );
        assert_eq!(
            access.admits_path(&root.join("parent/content/secret.md")),
            access.admits_path(&root.join("parent/content/absent.md"))
        );
    }
}

#[test]
fn tint_status_options_detect_staged_renames_only() {
    let (_dir, repo, own) = tests::committed_repo(&[
        ("staged-before.md", "staged bytes"),
        ("moved-before.md", "moved bytes"),
    ]);
    tests::stage_move(&repo, &own, "staged-before.md", "staged-after.md");
    std::fs::rename(own.join("moved-before.md"), own.join("moved-after.md")).unwrap();
    let statuses = repo.statuses(Some(&mut tint_status_options())).unwrap();
    let entries: Vec<_> = statuses
        .iter()
        .map(|entry| (entry.path().unwrap().to_owned(), entry.status()))
        .collect();
    // An index rename's entry path is its old path; the delta names both sides.
    let staged: Vec<_> = statuses
        .iter()
        .filter(|entry| entry.status().contains(git2::Status::INDEX_RENAMED))
        .filter_map(|entry| {
            let delta = entry.head_to_index()?;
            Some((
                delta.old_file().path()?.to_owned(),
                delta.new_file().path()?.to_owned(),
            ))
        })
        .collect();
    assert_eq!(
        staged,
        vec![(
            PathBuf::from("content/staged-before.md"),
            PathBuf::from("content/staged-after.md")
        )],
        "{entries:?}"
    );
    assert!(
        entries
            .iter()
            .all(|(_, status)| !status.contains(git2::Status::WT_RENAMED)),
        "{entries:?}"
    );
    assert!(
        entries
            .iter()
            .any(|(path, status)| path == "content/moved-after.md"
                && status.contains(git2::Status::WT_NEW)),
        "{entries:?}"
    );
}

#[test]
fn an_unstaged_move_tints_added_without_old_name() {
    let (_dir, _repo, own) =
        tests::committed_repo(&[("before.md", "identical bytes"), ("other.md", "other")]);
    std::fs::rename(own.join("before.md"), own.join("after.md")).unwrap();
    let access = ContentAccess::new(
        own,
        None,
        crate::context_repo::caller_scope::CallerScope::Human,
    );
    let rows = access.list_rows(None).unwrap();
    let moved = rows.iter().find(|r| r["name"] == "after.md").unwrap();
    assert_eq!(moved["gitState"], "added");
    assert!(moved.get("oldName").is_none(), "{moved}");
}

#[test]
fn a_delta_tint_keeps_its_single_row_pathspec() {
    let (_dir, _repo, own) =
        tests::committed_repo(&[("tracked.md", "first"), ("other.md", "other")]);
    std::fs::write(own.join("tracked.md"), "changed").unwrap();
    std::fs::write(own.join("untracked.md"), "new").unwrap();
    let access = ContentAccess::new(
        own.clone(),
        None,
        crate::context_repo::caller_scope::CallerScope::Human,
    );
    let listed = access.list_rows(None).unwrap();
    let mut row = access.row_for_path(&own.join("tracked.md")).unwrap();
    TINT_STATUSES.take();
    access.tint_rows(std::slice::from_mut(&mut row));
    assert_eq!(
        TINT_STATUSES.take(),
        vec![Some(PathBuf::from("content/tracked.md"))]
    );
    assert_eq!(row["gitState"], "modified");
    assert_eq!(
        &row,
        listed.iter().find(|r| r["name"] == "tracked.md").unwrap()
    );
}

#[test]
fn a_staged_rename_edited_since_keeps_its_old_name() {
    let (_dir, repo, own) =
        tests::committed_repo(&[("before.md", "identical bytes"), ("other.md", "other")]);
    tests::stage_move(&repo, &own, "before.md", "after.md");
    std::fs::write(own.join("after.md"), "identical bytes, then an edit").unwrap();
    let access = ContentAccess::new(
        own,
        None,
        crate::context_repo::caller_scope::CallerScope::Human,
    );
    let rows = access.list_rows(None).unwrap();
    let renamed = rows.iter().find(|r| r["name"] == "after.md").unwrap();
    assert_eq!(renamed["gitState"], "renamed", "{renamed}");
    assert_eq!(renamed["oldName"], "before.md", "{renamed}");
}

/// The rows a whole-repository status tints: what each listing showed before its status
/// was scoped.
fn whole_repo_rows(access: &ContentAccess, dir: Option<&str>) -> Vec<Value> {
    let mut rows = access.untinted_rows(dir).unwrap();
    apply_tints(&access.git_tints(None), rows.iter_mut());
    rows
}

#[test]
fn lite_rows_read_only_the_listed_folders_own_heads() {
    let (_dir, _repo, own) = tests::story_tree();
    let access = tests::human(own);
    ROW_READS.take();
    let rows = access.lite_rows(None).unwrap();
    assert_eq!(ROW_READS.take(), 2, "the root's story.md and notes.md");
    let names: Vec<_> = rows
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["e", "notes.md", "plain", "story.md"]);
    for folder in rows.iter().filter(|row| is_folder(row)) {
        assert_eq!(folder["kind"], "dir", "{folder}");
        for field in ["storyCount", "storyId", "title", "status", "epicFilePath"] {
            assert!(folder.get(field).is_none(), "{field}: {folder}");
        }
    }
    access.lite_rows(Some("e")).unwrap();
    assert_eq!(
        ROW_READS.take(),
        2,
        "e's README.md and s1.md, never e/n/deep.md"
    );
    // The summaries are what the complete listing reads on top: each child folder's own files.
    // The root's and `e`'s heads are kept from the listings above, so only plain's x.md.
    access.untinted_rows(None).unwrap();
    assert_eq!(ROW_READS.take(), 1);
}

#[test]
fn the_hubs_listing_is_lite_and_a_direct_listing_stays_complete() {
    let (_dir, _repo, own) = tests::story_tree();
    std::fs::write(own.join("notes.md"), "# Notes, edited").unwrap();
    let app = tauri::test::mock_builder()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let access = tests::human(own.clone());
    tauri::async_runtime::block_on(async {
        let list = |tint| {
            list_with(
                app.handle().clone(),
                access.clone(),
                ListFiles::default(),
                "team:acme/a",
                tint,
            )
        };
        let lite = list(false).await.unwrap();
        assert_eq!(lite["rows"], json!(access.lite_rows(None).unwrap()));
        let full = list(true).await.unwrap();
        assert_eq!(full["rows"], json!(access.list_rows(None).unwrap()));
        let rows = full["rows"].as_array().unwrap();
        let row = |name: &str| rows.iter().find(|row| row["name"] == name).unwrap();
        let epic = row("e");
        assert_eq!(epic["kind"], "epic");
        assert_eq!(epic["storyCount"], 1);
        assert_eq!(epic["storyId"], "E-1");
        assert_eq!(epic["title"], "Epic one");
        assert_eq!(epic["status"], "review");
        assert_eq!(epic["epicFilePath"], json!(own.join("e/README.md")));
        assert_eq!(row("plain")["kind"], "dir");
        assert_eq!(row("plain")["storyCount"], 0);
        assert_eq!(row("notes.md")["gitState"], "modified");
        assert_eq!(row("story.md")["kind"], "story");
        assert!(row("story.md").get("gitState").is_none());
        assert!(rows.iter().all(|row| row.get("pending").is_none()));
    });
}

#[test]
fn a_folder_listing_scopes_its_status_to_the_folder() {
    let (_dir, _repo, own) =
        tests::committed_repo(&[("sub/x.md", "x"), ("sub/y.md", "y"), ("sib/z.md", "z")]);
    std::fs::write(own.join("sub/x.md"), "x, edited").unwrap();
    std::fs::write(own.join("sib/z.md"), "z, edited").unwrap();
    std::fs::write(own.join("sub/fresh.md"), "fresh").unwrap();
    std::fs::create_dir_all(own.join("sub/nested")).unwrap();
    std::fs::write(own.join("sub/nested/new.md"), "new").unwrap();
    let access = tests::human(own);
    TINT_STATUSES.take();
    let rows = access.list_rows(Some("sub")).unwrap();
    let statuses = TINT_STATUSES.take();
    assert!(!statuses.is_empty());
    assert_eq!(statuses, vec![Some(PathBuf::from("content/sub"))]);
    let row = |name: &str| rows.iter().find(|row| row["name"] == name).unwrap();
    assert_eq!(row("x.md")["gitState"], "modified");
    assert_eq!(row("fresh.md")["gitState"], "added");
    assert!(row("y.md").get("gitState").is_none());
    assert!(row("nested").get("gitState").is_none());
    assert_eq!(rows, whole_repo_rows(&access, Some("sub")));
    TINT_STATUSES.take();
    access.list_rows(None).unwrap();
    assert_eq!(TINT_STATUSES.take(), vec![Some(PathBuf::from("content"))]);
}

#[test]
fn an_inherited_layer_in_the_same_repo_keeps_its_tints() {
    let (_tmp, root, access) = tests::inherited_docs();
    std::fs::write(root.join("parent/content/docs/inherited.md"), "edited").unwrap();
    std::fs::write(root.join("child/content/docs/own.md"), "edited").unwrap();
    TINT_STATUSES.take();
    let rows = access.list_rows(Some("docs")).unwrap();
    let statuses = TINT_STATUSES.take();
    assert!(!statuses.is_empty());
    assert_eq!(
        statuses,
        vec![
            Some(PathBuf::from("child/content/docs")),
            Some(PathBuf::from("parent/content/docs"))
        ]
    );
    let row = |name: &str| rows.iter().find(|row| row["name"] == name).unwrap();
    assert_eq!(row("inherited.md")["inheritedFrom"], "parent");
    assert_eq!(row("inherited.md")["gitState"], "modified");
    assert_eq!(row("own.md")["gitState"], "modified");
    assert_eq!(rows, whole_repo_rows(&access, Some("docs")));
}

#[test]
fn a_staged_move_into_the_listed_folder_stays_renamed() {
    let (_dir, repo, own) = tests::committed_repo(&[
        ("from/before.md", "identical bytes"),
        ("sub/other.md", "other"),
    ]);
    tests::stage_move(&repo, &own, "from/before.md", "sub/after.md");
    let access = tests::human(own);
    TINT_STATUSES.take();
    let rows = access.list_rows(Some("sub")).unwrap();
    // The scoped status can't see the old side; one whole status pairs the rename.
    assert_eq!(
        TINT_STATUSES.take(),
        vec![Some(PathBuf::from("content/sub")), None]
    );
    let moved = rows.iter().find(|row| row["name"] == "after.md").unwrap();
    assert_eq!(moved["gitState"], "renamed", "{moved}");
    assert_eq!(moved["oldName"], "before.md", "{moved}");
    assert_eq!(rows, whole_repo_rows(&access, Some("sub")));
}

/// The md/html heads `f` reads on this thread, with what it returns.
fn counting<T>(f: impl FnOnce() -> T) -> (T, usize) {
    ROW_READS.take();
    let value = f();
    (value, ROW_READS.take())
}

const STORY: &str = "---\nstory_id: S-1\ntitle: Root story\nstatus: todo\n---\n";
const EPIC: &str = "---\ntype: epic\nstory_id: E-1\ntitle: Epic one\nstatus: review\n---\n";
const NOTES: &str = "# Notes\n";
const PAGE: &str =
    "<html><head><meta name=\"cs:story-id\" content=\"H-1\"><meta name=\"cs:status\" \
                    content=\"draft\"><title>Html page</title></head></html>\n";
/// The mtime every [`doc_folder`] file gets, in the milliseconds a row carries.
const DOC_MTIME_MS: u64 = 1_700_000_000_123;

/// Set `path`'s mtime to `ms` past the epoch, so a test never relies on the clock's tick.
fn set_mtime(path: &Path, ms: u64) {
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms))
        .unwrap();
}

/// A folder of one file per row kind (a story, an epic, a plain md, an html story and a
/// non-doc file), each at [`DOC_MTIME_MS`], and an empty folder. Returns it canonical, as
/// rows spell it.
fn doc_folder() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    for (name, text) in [
        ("story.md", STORY),
        ("epic.md", EPIC),
        ("notes.md", NOTES),
        ("page.html", PAGE),
        ("data.txt", "plain text\n"),
    ] {
        std::fs::write(own.join(name), text).unwrap();
        set_mtime(&own.join(name), DOC_MTIME_MS);
    }
    std::fs::create_dir(own.join("folder")).unwrap();
    (tmp, own)
}

#[test]
fn rows_pin_their_json_for_each_kind() {
    let (_tmp, own) = doc_folder();
    let path = |name: &str| own.join(name).to_string_lossy().into_owned();
    let golden = |name: &str| match name {
        "story.md" => json!({"id":path(name),"path":path(name),"name":name,"kind":"story",
            "size":53,"mtime":DOC_MTIME_MS,"storyId":"S-1","title":"Root story","status":"todo"}),
        "epic.md" => json!({"id":path(name),"path":path(name),"name":name,"kind":"epic",
            "size":64,"mtime":DOC_MTIME_MS,"storyId":"E-1","title":"Epic one","status":"review"}),
        "notes.md" => json!({"id":path(name),"path":path(name),"name":name,"kind":"file",
            "size":8,"mtime":DOC_MTIME_MS,"storyId":null,"title":"Notes","status":null}),
        "page.html" => json!({"id":path(name),"path":path(name),"name":name,"kind":"story",
            "size":129,"mtime":DOC_MTIME_MS,"storyId":"H-1","title":"Html page","status":"draft"}),
        "data.txt" => json!({"id":path(name),"path":path(name),"name":name,"kind":"file",
            "size":11,"mtime":DOC_MTIME_MS}),
        "folder" => json!({"id":path(name),"path":path(name),"name":name,"kind":"dir",
            "size":null,"mtime":null}),
        _ => unreachable!(),
    };
    // The first pass reads each head, the second may serve it from memory: both give the golden.
    for pass in ["first", "second"] {
        for name in [
            "story.md",
            "epic.md",
            "notes.md",
            "page.html",
            "data.txt",
            "folder",
        ] {
            assert_eq!(
                row(&own.join(name)).unwrap(),
                golden(name),
                "{pass}: {name}"
            );
        }
    }
}

#[test]
fn warm_listing_reads_no_heads() {
    let (_tmp, own) = doc_folder();
    let access = tests::human(own.clone());
    let (cold, reads) = counting(|| access.lite_rows(None).unwrap());
    assert_eq!(reads, 4, "the story, the epic, the notes and the html page");
    let (warm, reads) = counting(|| access.lite_rows(None).unwrap());
    assert_eq!(reads, 0, "an unchanged folder reads no head");
    assert_eq!(warm, cold);
    // A new length moves the stamp: the next listing reads that one file and shows its head.
    std::fs::write(
        own.join("story.md"),
        "---\ntype: epic\nstory_id: S-1\ntitle: Now an epic\nstatus: done\n---\n",
    )
    .unwrap();
    let (edited, reads) = counting(|| access.lite_rows(None).unwrap());
    assert_eq!(reads, 1);
    let story = edited.iter().find(|row| row["name"] == "story.md").unwrap();
    assert_eq!(
        (&story["kind"], &story["title"], &story["status"]),
        (&json!("epic"), &json!("Now an epic"), &json!("done"))
    );
}

#[test]
fn listing_a_never_evicts_b() {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    for folder in ["a", "b"] {
        std::fs::create_dir(own.join(folder)).unwrap();
        for (name, text) in [("one.md", "# One"), ("two.md", STORY)] {
            std::fs::write(own.join(folder).join(name), text).unwrap();
            settle(&own.join(folder).join(name)).unwrap();
        }
    }
    let access = tests::human(own);
    assert_eq!(counting(|| access.lite_rows(Some("a")).unwrap()).1, 2);
    assert_eq!(counting(|| access.lite_rows(Some("b")).unwrap()).1, 2);
    assert_eq!(counting(|| access.lite_rows(Some("a")).unwrap()).1, 0);
}

#[test]
fn changed_stamp_rereads() {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    let file = own.join("doc.md");
    let title = |text: &str| {
        let (row, reads) = counting(|| row(&file).unwrap());
        assert_eq!(row["title"], text);
        reads
    };
    std::fs::write(&file, "# Title A").unwrap();
    set_mtime(&file, DOC_MTIME_MS);
    assert_eq!(title("Title A"), 1);
    assert_eq!(title("Title A"), 0, "unchanged");
    // A size change.
    std::fs::write(&file, "# Title A, longer").unwrap();
    set_mtime(&file, DOC_MTIME_MS);
    assert_eq!(title("Title A, longer"), 1, "a new size");
    assert_eq!(title("Title A, longer"), 0);
    // The same length, so only the mtime moves.
    std::fs::write(&file, "# Title B, longer").unwrap();
    set_mtime(&file, DOC_MTIME_MS + 1_000);
    assert_eq!(title("Title B, longer"), 1, "a new mtime");
    assert_eq!(title("Title B, longer"), 0);
    // Deleted and recreated with the same size, at an explicit new mtime.
    std::fs::remove_file(&file).unwrap();
    std::fs::write(&file, "# Title C, longer").unwrap();
    set_mtime(&file, DOC_MTIME_MS + 2_000);
    assert_eq!(title("Title C, longer"), 1, "recreated");
    assert_eq!(title("Title C, longer"), 0);
}

#[test]
fn an_unadmitted_path_reads_no_head() {
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().canonicalize().unwrap().join("secret.md");
    std::fs::write(&secret, STORY).unwrap();
    let (_tmp, own) = doc_folder();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&secret, own.join("link.md")).unwrap();
    let access = tests::human(own.clone());
    let (refused, reads) = counting(|| access.row_for_path(&secret));
    assert_eq!(refused.unwrap_err(), NOT_FOUND);
    assert_eq!(reads, 0);
    #[cfg(unix)]
    {
        let (refused, reads) = counting(|| access.row_for_path(&own.join("link.md")));
        assert_eq!(refused.unwrap_err(), NOT_FOUND, "a link out of the root");
        assert_eq!(reads, 0);
        let (listed, reads) = counting(|| access.lite_rows(None).unwrap());
        assert_eq!(reads, 4, "the folder's own docs, not the link's target");
        assert!(listed
            .iter()
            .all(|row| row["relativePath"] != "link.md" && row["path"] != json!(secret)));
    }
    // Nothing was kept for it: a direct row reads its head.
    assert_eq!(counting(|| row(&secret).unwrap()).1, 1);
}

#[cfg(unix)]
#[test]
fn a_failed_read_lists_plain_and_is_not_kept() {
    use std::os::unix::fs::PermissionsExt;
    let (_tmp, own) = doc_folder();
    let story = own.join("story.md");
    std::fs::set_permissions(&story, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::File::open(&story).is_ok() {
        // A privileged run reads it anyway, so it can't fail a read.
        return;
    }
    let access = tests::human(own);
    // The first pass reads all four heads; the second rereads only the story, as it was not kept.
    for (pass, want) in [("first", 4), ("second", 1)] {
        let (rows, reads) = counting(|| access.lite_rows(None).unwrap());
        assert_eq!(
            reads, want,
            "{pass}: the unreadable story is tried each time"
        );
        let row = rows.iter().find(|row| row["name"] == "story.md").unwrap();
        assert_eq!(row["kind"], "file", "{pass}: {row}");
        assert!(row.get("storyId").is_none(), "{pass}: {row}");
    }
    std::fs::set_permissions(&story, std::fs::Permissions::from_mode(0o644)).unwrap();
    let (rows, reads) = counting(|| access.lite_rows(None).unwrap());
    assert_eq!(reads, 1, "only the story, now readable");
    let row = rows.iter().find(|row| row["name"] == "story.md").unwrap();
    assert_eq!(
        (&row["kind"], &row["storyId"]),
        (&json!("story"), &json!("S-1"))
    );
}

#[test]
fn row_meta_cap_is_150k() {
    assert_eq!(ROW_META_CAP, 150_000);
}

#[test]
fn cached_rows_equal_uncached() {
    let (_tmp, own) = doc_folder();
    let names = [
        "story.md",
        "epic.md",
        "notes.md",
        "page.html",
        "data.txt",
        "folder",
    ];
    let same_as_a_fresh_read = |when: &str| {
        for name in names {
            let path = own.join(name);
            row(&path).unwrap();
            let (hit, reads) = counting(|| row(&path).unwrap());
            assert_eq!(reads, 0, "{when}: {name} is served from memory");
            assert_eq!(
                hit,
                row_with(&RowMetaCache::new(ROW_META_CAP), &path).unwrap(),
                "{when}: {name}"
            );
        }
    };
    same_as_a_fresh_read("unchanged");
    std::fs::write(own.join("notes.md"), "# Notes, edited\n").unwrap();
    std::fs::write(own.join("page.html"), "<title>Another page</title>").unwrap();
    for name in ["notes.md", "page.html"] {
        settle(&own.join(name)).unwrap();
    }
    same_as_a_fresh_read("edited");
}

#[test]
fn non_doc_and_dir_never_stored() {
    let (_tmp, own) = doc_folder();
    let cache = RowMetaCache::new(ROW_META_CAP);
    for name in ["data.txt", "folder"] {
        assert_eq!(counting(|| row_with(&cache, &own.join(name)).unwrap()).1, 0);
    }
    assert_eq!(RowMetaCache::len(&cache), 0);
    assert_eq!(
        counting(|| row_with(&cache, &own.join("notes.md")).unwrap()).1,
        1
    );
    assert_eq!(RowMetaCache::len(&cache), 1, "a doc's head is kept");
}

#[test]
fn row_meta_overflow_starts_over_and_stays_correct() {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    let names = ["a.md", "b.md", "c.md", "d.md"];
    for name in names {
        std::fs::write(own.join(name), format!("# Title {name}")).unwrap();
        settle(&own.join(name)).unwrap();
    }
    // Never the process-wide cache: starting it over would make a parallel test read again.
    let cache = RowMetaCache::new(3);
    let rows = |names: &[&str]| {
        counting(|| {
            names
                .iter()
                .map(|name| row_with(&cache, &own.join(name)).unwrap())
                .collect::<Vec<_>>()
        })
    };
    let fresh = |names: &[&str]| {
        names
            .iter()
            .map(|name| row_with(&RowMetaCache::new(3), &own.join(name)).unwrap())
            .collect::<Vec<_>>()
    };
    let (first, reads) = rows(&names[..3]);
    assert_eq!((reads, RowMetaCache::len(&cache)), (3, 3));
    assert_eq!(rows(&names[..3]).1, 0, "all three kept");
    // A fourth file is past the cap: the map starts over with it alone.
    let (fourth, reads) = rows(&names[3..]);
    assert_eq!((reads, RowMetaCache::len(&cache)), (1, 1));
    assert_eq!(fourth, fresh(&names[3..]));
    assert_eq!(rows(&names[3..]).1, 0, "the fourth is kept");
    // The three it cleared are read again, and their rows are unchanged.
    let (again, reads) = rows(&names[..3]);
    assert_eq!(reads, 3);
    assert_eq!(again, first);
    assert_eq!(first, fresh(&names[..3]));
}

#[test]
fn moved_stamp_serves_but_not_stored() {
    use crate::commands::pipeline_scanner::scan_cache::seams;
    let (_tmp, own) = doc_folder();
    let story = own.join("story.md");
    let cache = RowMetaCache::new(ROW_META_CAP);
    // Between the read and its re-stat, the file grows.
    let grown = story.clone();
    seams::set_before_restat(Some(Box::new(move |path: &Path| {
        if path == grown {
            let mut text = std::fs::read_to_string(path).unwrap();
            text.push_str("# Later\n");
            std::fs::write(path, text).unwrap();
        }
    })));
    let (served, reads) = counting(|| row_with(&cache, &story).unwrap());
    seams::set_before_restat(None);
    assert_eq!(reads, 1);
    assert_eq!(
        (&served["storyId"], &served["title"]),
        (&json!("S-1"), &json!("Root story")),
        "the row is served from the read"
    );
    assert_eq!(RowMetaCache::len(&cache), 0, "but its head isn't kept");
    // The hook's write left the story racy; settled, the next read is kept.
    settle(&story).unwrap();
    assert_eq!(counting(|| row_with(&cache, &story).unwrap()).1, 1);
    assert_eq!(
        counting(|| row_with(&cache, &story).unwrap()).1,
        0,
        "a read whose stamp held is kept"
    );
}

// ----- The racy-clean guard: a head read too close to its mtime isn't kept -----

/// [`DOC_MTIME_MS`] as a time.
fn doc_mtime() -> std::time::SystemTime {
    std::time::UNIX_EPOCH + std::time::Duration::from_millis(DOC_MTIME_MS)
}

#[test]
fn a_same_tick_rewrite_is_seen_by_the_next_listing() {
    use crate::content_engine::mtime_cache::clock;
    let (_tmp, own) = doc_folder();
    let story = own.join("story.md");
    let _clock = clock::set_now(doc_mtime());
    let cache = RowMetaCache::new(ROW_META_CAP);
    let (row, reads) = counting(|| row_with(&cache, &story).unwrap());
    assert_eq!((reads, &row["status"]), (1, &json!("todo")));
    assert_eq!(RowMetaCache::len(&cache), 0, "served, not kept");

    // A same-length rewrite in the same tick keeps the stamp.
    std::fs::write(&story, STORY.replace("todo", "done")).unwrap();
    set_mtime(&story, DOC_MTIME_MS);
    let (row, reads) = counting(|| row_with(&cache, &story).unwrap());
    assert_eq!(
        (reads, &row["status"]),
        (1, &json!("done")),
        "the next listing reads it again"
    );
    assert_eq!(RowMetaCache::len(&cache), 0);
}

#[test]
fn a_rewrite_during_the_read_onto_its_tick_is_not_kept() {
    use crate::commands::pipeline_scanner::scan_cache::seams;
    use crate::content_engine::mtime_cache::{clock, RACY_WINDOW};
    let (_tmp, own) = doc_folder();
    let story = own.join("story.md");
    let _clock = clock::set_now(doc_mtime());
    // The read starts within the window; before its re-stat the clock passes the window and a
    // same-length rewrite lands on the same mtime, so the re-stat still matches.
    let target = story.clone();
    let mut later = None;
    seams::set_before_restat(Some(Box::new(move |path: &Path| {
        if path == target && later.is_none() {
            later = Some(clock::set_now(doc_mtime() + RACY_WINDOW));
            std::fs::write(path, STORY.replace("todo", "done")).unwrap();
            set_mtime(path, DOC_MTIME_MS);
        }
    })));
    let cache = RowMetaCache::new(ROW_META_CAP);
    let (row, reads) = counting(|| row_with(&cache, &story).unwrap());
    seams::set_before_restat(None);
    assert_eq!(
        (reads, &row["status"]),
        (1, &json!("todo")),
        "served from the read"
    );
    assert_eq!(RowMetaCache::len(&cache), 0, "but not kept");
    let (row, reads) = counting(|| row_with(&cache, &story).unwrap());
    assert_eq!(
        (reads, &row["status"]),
        (1, &json!("done")),
        "the next listing reads it again"
    );
}

#[test]
fn an_old_file_is_stored_and_served_warm() {
    use crate::content_engine::mtime_cache::{clock, RACY_WINDOW};
    let (_tmp, own) = doc_folder();
    let story = own.join("story.md");
    let _clock = clock::set_now(doc_mtime() + RACY_WINDOW + std::time::Duration::from_nanos(1));
    let cache = RowMetaCache::new(ROW_META_CAP);
    assert_eq!(counting(|| row_with(&cache, &story).unwrap()).1, 1);
    assert_eq!(RowMetaCache::len(&cache), 1);
    assert_eq!(
        counting(|| row_with(&cache, &story).unwrap()).1,
        0,
        "the second listing reads nothing"
    );
}

// ----- listing admission ---------------------------------------------------

/// A root with one entry of each kind a listing meets: a story, a plain file, a dot file, a
/// folder holding a story, and a link to that story. Returns it canonical, as rows spell it.
#[cfg(unix)]
fn listing_tree() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    std::fs::create_dir(own.join("sub")).unwrap();
    for (name, text) in [
        ("story.md", STORY),
        ("data.txt", "plain text\n"),
        (".notes.md", NOTES),
        ("sub/inner.md", STORY),
    ] {
        std::fs::write(own.join(name), text).unwrap();
        set_mtime(&own.join(name), DOC_MTIME_MS);
    }
    std::os::unix::fs::symlink(own.join("sub/inner.md"), own.join("linked.md")).unwrap();
    (tmp, own)
}

/// Every entry `read_dir` finds in `dir` under `access.own`, hidden ones aside: the listing
/// holds `row_for_path`'s row for it when that admits it, and no row for it when it refuses.
/// A row may be missing where another child's row has its name (a link and its target).
fn assert_listing_matches_row_for_path(access: &ContentAccess, dir: &str) {
    let listed = access.lite_rows(Some(dir)).unwrap();
    let by_relative = |relative: &Path| {
        listed
            .iter()
            .find(|row| row["relativePath"] == json!(relative))
    };
    let folder = access.own.join(dir);
    for entry in std::fs::read_dir(&folder).unwrap() {
        let name = entry.unwrap().file_name();
        if codesense_fs_core::filters::is_hidden_from_listing(&name.to_string_lossy()) {
            continue;
        }
        let child = folder.join(&name);
        let relative = access.logical_path(&child).unwrap();
        match (access.row_for_path(&child), by_relative(&relative)) {
            (Ok(expected), Some(row)) => assert_eq!(row, &expected, "{relative:?}"),
            (Ok(expected), None) => assert!(
                listed.iter().any(|row| row["name"] == expected["name"]),
                "{relative:?} is admitted but not listed"
            ),
            (Err(_), None) => {}
            (Err(_), Some(row)) => panic!("{relative:?} is refused but listed: {row}"),
        }
    }
}

#[cfg(unix)]
#[test]
fn a_listing_pins_its_rows_for_each_entry_kind() {
    let (_tmp, own) = listing_tree();
    let path = |relative: &str| own.join(relative).to_string_lossy().into_owned();
    let story = |relative: &str, listed_as: &str, name: &str| {
        json!({"id":path(relative),"path":path(relative),"name":name,"kind":"story","size":53,
            "mtime":DOC_MTIME_MS,"storyId":"S-1","title":"Root story","status":"todo",
            "root":own,"relativePath":listed_as})
    };
    let golden = [
        json!({"id":path(".notes.md"),"path":path(".notes.md"),"name":".notes.md","kind":"file",
            "size":8,"mtime":DOC_MTIME_MS,"storyId":null,"title":"Notes","status":null,
            "root":own,"relativePath":".notes.md"}),
        json!({"id":path("data.txt"),"path":path("data.txt"),"name":"data.txt","kind":"file",
            "size":11,"mtime":DOC_MTIME_MS,"root":own,"relativePath":"data.txt"}),
        // The link lists as its target, under the link's own relative path.
        story("sub/inner.md", "linked.md", "inner.md"),
        story("story.md", "story.md", "story.md"),
        json!({"id":path("sub"),"path":path("sub"),"name":"sub","kind":"dir","size":null,
            "mtime":null,"root":own,"relativePath":"sub","storyCount":1}),
    ];
    let access = tests::human(own.clone());
    for pass in ["cold", "warm"] {
        assert_eq!(access.untinted_rows(None).unwrap(), golden, "{pass}");
    }
    assert_listing_matches_row_for_path(&access, "");
    assert_listing_matches_row_for_path(&access, "sub");
}

#[cfg(unix)]
#[test]
fn links_list_as_their_target_inside_the_root_and_not_at_all_outside_it() {
    let outside = tempfile::tempdir().unwrap();
    let outside = outside.path().canonicalize().unwrap();
    std::fs::write(outside.join("secret.md"), STORY).unwrap();
    let (_tmp, own) = listing_tree();
    let link = |target: &Path, name: &str| std::os::unix::fs::symlink(target, own.join(name));
    link(&outside.join("secret.md"), "escape.md").unwrap();
    link(&outside, "escape-dir").unwrap();
    link(&own.join("missing.md"), "dangling.md").unwrap();
    link(&own.join("sub"), "sub-link").unwrap();
    let access = tests::human(own.clone());

    let listed = access.lite_rows(None).unwrap();
    for refused in ["escape.md", "escape-dir", "dangling.md"] {
        assert_eq!(
            access.row_for_path(&own.join(refused)).unwrap_err(),
            NOT_FOUND,
            "{refused}"
        );
        assert!(
            listed.iter().all(|row| row["relativePath"] != refused),
            "{refused} is listed"
        );
    }
    assert!(listed
        .iter()
        .all(|row| Path::new(row["path"].as_str().unwrap()).starts_with(&own)));
    let linked = listed.iter().find(|row| row["relativePath"] == "linked.md");
    assert_eq!(linked.unwrap()["path"], json!(own.join("sub/inner.md")));
    assert_listing_matches_row_for_path(&access, "");

    // A folder link out of the root lists nothing; one inside it lists its target's entries.
    assert_eq!(access.lite_rows(Some("escape-dir")).unwrap_err(), NOT_FOUND);
    let through = access.lite_rows(Some("sub-link")).unwrap();
    assert_eq!(through.len(), 1);
    assert_eq!(through[0]["path"], json!(own.join("sub/inner.md")));
    assert_eq!(through[0]["relativePath"], "sub/inner.md");
}

#[test]
fn hidden_names_in_any_case_never_list() {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    for name in [
        ".env",
        ".ENV.local",
        "ID_RSA",
        "key.PEM",
        ".DS_Store",
        "notes.md",
    ] {
        std::fs::write(own.join(name), NOTES).unwrap();
    }
    for dir in [".GIT", ".svn"] {
        std::fs::create_dir(own.join(dir)).unwrap();
        std::fs::write(own.join(dir).join("notes.md"), NOTES).unwrap();
    }
    let access = tests::human(own);
    let names: Vec<Value> = access
        .untinted_rows(None)
        .unwrap()
        .into_iter()
        .map(|row| row["name"].clone())
        .collect();
    assert_eq!(names, [json!("notes.md")]);
    for dir in [".GIT", ".svn"] {
        assert!(access.lite_rows(Some(dir)).is_err(), "{dir}");
    }
}

#[test]
fn a_folder_outside_the_root_or_through_dot_dot_is_refused() {
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), STORY).unwrap();
    let (_tmp, own) = doc_folder();
    let access = tests::human(own);
    for dir in [
        outside.path().to_str().unwrap(),
        "..",
        "../..",
        "folder/../..",
        "folder/../../secret.md",
    ] {
        assert_eq!(access.lite_rows(Some(dir)).unwrap_err(), NOT_FOUND, "{dir}");
        assert_eq!(
            access.untinted_rows(Some(dir)).unwrap_err(),
            NOT_FOUND,
            "{dir}"
        );
    }
}

#[test]
fn a_team_caller_with_a_view_lists_only_what_its_sharing_admits() {
    use crate::context_repo::caller_scope::CallerScope;
    use crate::context_repo::inheritance::team_view;
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    std::fs::remove_file(root.join("child/content/shared.md")).unwrap();
    let view = team_view(&root, "acme/ctx", "child");
    let access = ContentAccess::new(
        view.own_content().own_path().unwrap().into(),
        Some(view.clone()),
        CallerScope::Team(view),
    );
    let rows = access.list_rows(None).unwrap();
    let shared = rows.iter().find(|r| r["name"] == "shared.md").unwrap();
    assert_eq!(shared["inheritedFrom"], "parent");
    assert!(rows.iter().all(|r| !r["path"]
        .as_str()
        .unwrap()
        .ends_with("parent/content/secret.md")));
    assert_eq!(
        access
            .admits_path(&root.join("parent/content/secret.md"))
            .unwrap_err(),
        NOT_FOUND
    );
}

/// A scratch folder no team owns, holding a note and two folders that are org roots of their
/// own: one with an `org.yml` and one with only a `teams.yml`.
fn scratch_with_org_roots() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    std::fs::write(own.join("plain.md"), NOTES).unwrap();
    for (dir, file, text) in [
        (
            "org-root",
            "org.yml",
            "slug: other/org\ndisplay_name: Other\ncreated_at: \"2026-01-01T00:00:00Z\"\n",
        ),
        ("teams-root", "teams.yml", "teams:\n  - name: crew\n"),
    ] {
        std::fs::create_dir(own.join(dir)).unwrap();
        std::fs::write(own.join(dir).join(file), text).unwrap();
        std::fs::write(own.join(dir).join("inside.md"), NOTES).unwrap();
    }
    (tmp, own)
}

#[test]
fn team_and_unknown_callers_without_a_view_keep_the_per_row_gate() {
    use crate::context_repo::caller_scope::CallerScope;
    let (_fixture, root) = crate::context_repo::inheritance::test_fixture();
    let view = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "child");
    let (_tmp, own) = scratch_with_org_roots();
    for caller in [CallerScope::Team(view), CallerScope::Unknown] {
        let access = ContentAccess::new(own.clone(), None, caller.clone());
        let names: Vec<Value> = access
            .lite_rows(None)
            .unwrap()
            .into_iter()
            .map(|row| row["name"].clone())
            .collect();
        assert_eq!(names, [json!("plain.md")], "{caller:?}");
        for dir in ["org-root", "teams-root"] {
            assert_eq!(
                access.row_for_path(&own.join(dir)).unwrap_err(),
                NOT_FOUND,
                "{caller:?}: {dir}"
            );
        }
        assert_listing_matches_row_for_path(&access, "");
    }
    // A person sees every folder.
    let names: Vec<Value> = tests::human(own)
        .lite_rows(None)
        .unwrap()
        .into_iter()
        .map(|row| row["name"].clone())
        .collect();
    assert_eq!(
        names,
        [json!("org-root"), json!("plain.md"), json!("teams-root")]
    );
}

#[test]
fn only_one_plain_name_is_a_listed_child() {
    let folder = Path::new("/root/folder");
    assert_eq!(
        plain_child(folder, std::ffi::OsStr::new("notes.md")),
        Some(folder.join("notes.md"))
    );
    assert_eq!(
        plain_child(folder, std::ffi::OsStr::new(".notes.md")),
        Some(folder.join(".notes.md"))
    );
    for odd in ["", ".", "..", "a/b", "/abs", "./a", "a/", "a\0b"] {
        assert_eq!(
            plain_child(folder, std::ffi::OsStr::new(odd)),
            None,
            "{odd:?}"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_persons_listing_equals_row_for_path_for_every_child() {
    let (_tmp, own) = listing_tree();
    for (name, text) in [
        ("epic.md", EPIC),
        ("page.html", PAGE),
        ("sub/notes.md", NOTES),
    ] {
        std::fs::write(own.join(name), text).unwrap();
    }
    std::os::unix::fs::symlink(own.join("sub"), own.join("sub-link")).unwrap();
    std::os::unix::fs::symlink(own.join("story.md"), own.join("sub/story-link.md")).unwrap();
    std::os::unix::fs::symlink(own.join("gone.md"), own.join("sub/dangling.md")).unwrap();
    let access = tests::human(own);
    for pass in ["cold", "warm"] {
        for dir in ["", "sub", "sub-link"] {
            assert_listing_matches_row_for_path(&access, dir);
        }
        assert!(!access.lite_rows(None).unwrap().is_empty(), "{pass}");
    }
}

/// The canonicalizes a person's listing makes, whatever the folder's size: the root and the
/// folder when it is admitted, and the folder again after its rows.
const LISTING_CANONICALIZES: usize = 3;

#[test]
fn a_persons_listing_canonicalizes_a_constant_number_of_times() {
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().canonicalize().unwrap();
    std::fs::create_dir(own.join("big")).unwrap();
    for n in 0..100 {
        std::fs::write(own.join(format!("big/{n}.md")), NOTES).unwrap();
    }
    let canonicalizes = |access: &ContentAccess| {
        CANONICALIZES.take();
        let rows = access.lite_rows(Some("big")).unwrap();
        assert_eq!(rows.len(), 100);
        CANONICALIZES.take()
    };
    let person = tests::human(own.clone());
    assert!(canonicalizes(&person) <= LISTING_CANONICALIZES);
    assert!(canonicalizes(&person) <= LISTING_CANONICALIZES, "warm");
    // Other callers still admit every row: two canonicalizes each.
    let unknown = ContentAccess::new(
        own,
        None,
        crate::context_repo::caller_scope::CallerScope::Unknown,
    );
    assert!(canonicalizes(&unknown) >= 200);
}

/// A root holding `a/one.md` and `b/two.md`, and a folder outside it holding `secret.md`.
#[cfg(unix)]
fn swap_tree() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let (own, outside) = (base.join("own"), base.join("outside"));
    for (dir, name) in [
        (&own, "a/one.md"),
        (&own, "b/two.md"),
        (&outside, "secret.md"),
    ] {
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, STORY).unwrap();
    }
    (tmp, own, outside)
}

/// Swap `own/a` for a link to `target` between the listing's rows and its folder re-check.
#[cfg(unix)]
fn swap_folder_before_recheck(own: &Path, target: &Path) {
    let (own, target) = (own.to_path_buf(), target.to_path_buf());
    BEFORE_FOLDER_RECHECK.set(Some(Box::new(move || {
        std::fs::rename(own.join("a"), own.join("a-moved")).unwrap();
        std::os::unix::fs::symlink(&target, own.join("a")).unwrap();
    })));
}

#[cfg(unix)]
#[test]
fn a_folder_swapped_for_a_link_out_of_the_root_mid_listing_lists_nothing() {
    let (_tmp, own, outside) = swap_tree();
    let access = tests::human(own.clone());
    swap_folder_before_recheck(&own, &outside);
    assert_eq!(access.lite_rows(Some("a")).unwrap_err(), NOT_FOUND);
    assert!(BEFORE_FOLDER_RECHECK.take().is_none(), "the hook ran");
}

#[cfg(unix)]
#[test]
fn a_folder_swapped_inside_the_root_mid_listing_is_listed_again_per_row() {
    let (_tmp, own, _outside) = swap_tree();
    let access = tests::human(own.clone());
    swap_folder_before_recheck(&own, &own.join("b"));
    let rows = access.lite_rows(Some("a")).unwrap();
    // Listed again through the link: `b`'s entries, as the per-row listing gives them.
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["path"], json!(own.join("b/two.md")));
    assert_eq!(rows, access.lite_rows(Some("a")).unwrap());
}

// ----- a team's listing through a view -------------------------------------

/// The org of [`crate::context_repo::inheritance::test_fixture`], canonical, with one of each
/// entry a view listing meets. The child team's `dir` holds a story, a plain md, a non-doc file,
/// a folder, a file named `content`, hidden names, a name holding `\`, a link inside the team, a
/// link to another team's file, a link out of the org, a dangling link and a folder link;
/// `link-dir` is a link to `dir`. The parent team shares `dir/shared-in-dir.md` and
/// `shared-dir/shared.md` and keeps `dir/secret-in-dir.md` and `hidden-dir/hidden.md`; the
/// sibling team holds `dir/sibling.md`.
#[cfg(unix)]
fn view_tree() -> (tempfile::TempDir, tempfile::TempDir, PathBuf) {
    let (tmp, root) = crate::context_repo::inheritance::test_fixture();
    let root = root.canonicalize().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), STORY).unwrap();
    for (relative, text) in [
        ("child/content/dir/story.md", STORY),
        ("child/content/dir/notes.md", NOTES),
        ("child/content/dir/data.txt", "plain text\n"),
        ("child/content/dir/content", "a file named content\n"),
        ("child/content/dir/sub/inner.md", STORY),
        ("child/content/dir/.env", "TOKEN=1\n"),
        ("child/content/dir/.git/HEAD", "ref: refs/heads/main\n"),
        ("child/content/dir/a\\b.md", NOTES),
        ("parent/content/dir/shared-in-dir.md", STORY),
        ("parent/content/dir/secret-in-dir.md", STORY),
        ("parent/content/shared-dir/shared.md", STORY),
        ("parent/content/hidden-dir/hidden.md", STORY),
        ("sibling/content/dir/sibling.md", STORY),
    ] {
        let path = root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    std::fs::write(
        root.join("parent/config/sharing.yml"),
        "share:\n  - content/shared.md\n  - content/dir/shared-in-dir.md\n  \
         - content/shared-dir/shared.md\n  - panes/parent.html\n",
    )
    .unwrap();
    let dir = root.join("child/content/dir");
    let link = |target: &Path, name: &str| std::os::unix::fs::symlink(target, dir.join(name));
    link(&dir.join("story.md"), "linked.md").unwrap();
    link(&root.join("sibling/content/secret.md"), "escape.md").unwrap();
    link(&outside.path().join("secret.md"), "outside.md").unwrap();
    link(&dir.join("gone.md"), "dangling.md").unwrap();
    link(&dir.join("sub"), "sub-link").unwrap();
    std::os::unix::fs::symlink(&dir, root.join("child/content/link-dir")).unwrap();
    (tmp, outside, root)
}

/// The access the app builds when `caller` lists `team`'s folder: `caller`'s selected view of
/// that team, as `access_for` takes it. `None` is a person.
fn app_access(root: &Path, caller: Option<&str>, team: &str) -> ContentAccess {
    use crate::context_repo::caller_scope::CallerScope;
    use crate::context_repo::inheritance::team_view;
    let caller = caller.map_or(CallerScope::Human, |caller| {
        CallerScope::Team(team_view(root, "acme/ctx", caller))
    });
    let listed = team_view(root, "acme/ctx", team);
    let own = listed.own_content().own_path().unwrap().to_path_buf();
    let view = caller.selected_view(listed, team).unwrap();
    ContentAccess::new(own, Some(view), caller)
}

/// A view on `view`'s team, listing `team`'s folder, with `caller` the caller: a pair the app
/// never builds, for the tests that need the caller and the view to differ.
#[cfg(unix)]
fn view_access(root: &Path, team: &str, view: &str, caller: &str) -> ContentAccess {
    use crate::context_repo::caller_scope::CallerScope;
    use crate::context_repo::inheritance::team_view;
    let own = team_view(root, "acme/ctx", team)
        .own_content()
        .own_path()
        .unwrap()
        .to_path_buf();
    ContentAccess::new(
        own,
        Some(team_view(root, "acme/ctx", view)),
        CallerScope::Team(team_view(root, "acme/ctx", caller)),
    )
}

/// Every caller and view pair a team's folder is listed through: the team listing its own
/// folder, the two other teams the app lets list it (the parent team, and a team it shares
/// nothing with), a person, the parent listing its own folder for its child (a pair only tests
/// build), and the child listing its parent's folder through its own view.
#[cfg(unix)]
fn view_pairs(root: &Path) -> Vec<(&'static str, ContentAccess)> {
    vec![
        (
            "child lists child",
            app_access(root, Some("child"), "child"),
        ),
        (
            "parent lists child",
            app_access(root, Some("parent"), "child"),
        ),
        (
            "sibling lists child",
            app_access(root, Some("sibling"), "child"),
        ),
        ("a person lists child", app_access(root, None, "child")),
        (
            "child lists parent through the parent's view",
            view_access(root, "parent", "parent", "child"),
        ),
        (
            "child lists parent through its own view",
            app_access(root, Some("child"), "parent"),
        ),
    ]
}

/// `dir`'s listing through `access`: the whole map equals today's per-row loop's, keys and
/// JSON; each file row equals the row for its path in the nearest layer holding it; and each
/// plain file in the own layer's copy of `dir` is listed exactly when its own row admits it,
/// when that copy is a real folder (a folder reached through a link lists no file) and the
/// file's name is UTF-8 (one that isn't is never listed).
#[cfg(unix)]
fn assert_view_listing_is_todays(
    access: &ContentAccess,
    dir: &str,
    label: &str,
) -> std::collections::BTreeMap<String, Value> {
    let relative = access.logical_path(Path::new(dir)).unwrap();
    let listed = access.entries(&relative).unwrap();
    let old = access.per_row_view_entries(&relative).unwrap();
    assert_eq!(listed, old, "{label}: {dir:?}");
    for (name, row) in &listed {
        if row["kind"] == "dir" {
            continue;
        }
        let path = Path::new(row["relativePath"].as_str().unwrap());
        assert_eq!(
            Ok(row),
            access.row_for_logical_path(path).as_ref(),
            "{label}: {dir:?}/{name}"
        );
    }
    let own_layer = access
        .view
        .as_ref()
        .unwrap()
        .own_content()
        .own_path()
        .is_some_and(|own| own == access.own);
    let folder = access.own.join(&relative);
    if own_layer && folder.canonicalize().is_ok_and(|real| real == folder) {
        for entry in std::fs::read_dir(&folder).unwrap() {
            let entry = entry.unwrap();
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if !entry.file_type().unwrap().is_file()
                || codesense_fs_core::filters::is_hidden_from_listing(&name)
                || name.contains('\\')
            {
                continue;
            }
            assert_eq!(
                listed.get(&name).is_some(),
                access.row_for_path(&entry.path()).is_ok(),
                "{label}: {dir:?}/{name}"
            );
        }
    }
    listed
}

/// Whether `view_pairs(..)[pair]` lists `dir` with its own layer's folder admitted once. Each
/// pair listing the child team's folder does where the child holds the folder as a real one; the
/// parent's view over its own folder does where the parent holds it and its child, the caller,
/// sees it through a shared file. A folder through a link, one the layer doesn't hold, one the
/// caller is refused, and any listing of an ancestor's folder go per row.
#[cfg(unix)]
fn lists_own_layer_once(pair: usize, dir: &str) -> bool {
    match pair {
        0..=3 => matches!(dir, "" | "dir" | "dir/sub"),
        4 => matches!(dir, "" | "dir" | "shared-dir"),
        _ => false,
    }
}

#[cfg(unix)]
#[test]
fn a_view_listing_equals_todays_loop_for_every_caller_pair() {
    let (_tmp, _outside, root) = view_tree();
    for (pair, (label, access)) in view_pairs(&root).into_iter().enumerate() {
        for pass in ["cold", "warm"] {
            for dir in ["", "dir", "dir/sub", "shared-dir", "hidden-dir", "link-dir"] {
                OWN_LAYER_ADMITTED_ONCE.set(false);
                assert_view_listing_is_todays(&access, dir, &format!("{label} ({pass})"));
                assert_eq!(
                    OWN_LAYER_ADMITTED_ONCE.take(),
                    lists_own_layer_once(pair, dir),
                    "{label} ({pass}): {dir:?} admitted once"
                );
            }
        }
    }
}

/// Rows built from the canonical folder keep today's shape when the org is reached through a
/// link: a file's id and path are its real path, a folder's its lexical one.
#[cfg(unix)]
#[test]
fn a_team_reached_through_a_link_lists_files_at_their_real_path() {
    let (_tmp, _outside, root) = view_tree();
    let aliases = tempfile::tempdir().unwrap();
    let alias = aliases.path().canonicalize().unwrap().join("org");
    std::os::unix::fs::symlink(&root, &alias).unwrap();
    let access = app_access(&alias, Some("child"), "child");
    assert_eq!(access.own, alias.join("child/content"));
    OWN_LAYER_ADMITTED_ONCE.set(false);
    let listed = assert_view_listing_is_todays(&access, "dir", "through a link");
    assert!(
        OWN_LAYER_ADMITTED_ONCE.take(),
        "the folder is admitted once"
    );
    for (name, row) in &listed {
        let path = Path::new(row["path"].as_str().unwrap());
        assert_eq!(row["id"], row["path"], "{name}");
        if row["kind"] == "dir" {
            assert_eq!(path, alias.join("child/content/dir").join(name));
        } else if name == "shared-in-dir.md" {
            assert_eq!(path, root.join("parent/content/dir/shared-in-dir.md"));
        } else {
            assert_eq!(path, root.join("child/content/dir").join(name), "{name}");
        }
    }
    assert!(listed.contains_key("story.md") && listed.contains_key("sub"));
}

#[test]
fn the_apps_cross_team_pairs_list_through_the_listed_teams_view() {
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    for caller in ["child", "parent", "sibling"] {
        let access = app_access(&root, Some(caller), "child");
        assert_eq!(access.view.as_ref().unwrap().reader_team(), "child");
        assert!(matches!(&access.caller,
            crate::context_repo::caller_scope::CallerScope::Team(view) if view.reader_team() == caller));
        assert_eq!(access.layers().len(), 3, "{caller}: own, parent and grand");
    }
    // A child selecting its parent keeps its own view, over the parent's folder.
    let access = app_access(&root, Some("child"), "parent");
    assert_eq!(access.view.as_ref().unwrap().reader_team(), "child");
    assert_eq!(access.own, root.join("parent/content"));
}

#[cfg(unix)]
#[test]
fn a_view_listing_holds_the_teams_rows_and_what_its_parent_shares() {
    let (_tmp, _outside, root) = view_tree();
    for (label, access) in &view_pairs(&root)[..4] {
        let listed = assert_view_listing_is_todays(access, "dir", label);
        let names: Vec<&str> = listed.keys().map(String::as_str).collect();
        assert_eq!(
            names,
            [
                "content",
                "data.txt",
                "notes.md",
                "shared-in-dir.md",
                "story.md",
                "sub"
            ],
            "{label}"
        );
        assert_eq!(listed["shared-in-dir.md"]["inheritedFrom"], "parent");
        assert_eq!(listed["sub"]["kind"], "dir");
        assert_eq!(listed["content"]["kind"], "file", "{label}");
        assert_eq!(
            listed["content"],
            {
                let mut row = access
                    .row_for_path(&root.join("child/content/dir/content"))
                    .unwrap();
                row["relativePath"] = json!("dir/content");
                row
            },
            "{label}: a file named content keeps its own row"
        );
        let root_names: Vec<String> = assert_view_listing_is_todays(access, "", label)
            .into_keys()
            .collect();
        assert!(root_names.contains(&"shared-dir".to_owned()), "{label}");
        assert!(!root_names.contains(&"hidden-dir".to_owned()), "{label}");
        assert!(!root_names.contains(&"link-dir".to_owned()), "{label}");
    }
}

#[cfg(unix)]
#[test]
fn a_view_listing_refuses_another_teams_private_path() {
    let (_tmp, _outside, root) = view_tree();
    for (label, access) in view_pairs(&root) {
        for dir in ["", "dir"] {
            for row in assert_view_listing_is_todays(&access, dir, label).values() {
                let path = Path::new(row["path"].as_str().unwrap());
                assert!(!path.starts_with(root.join("sibling")), "{label}: {row}");
            }
        }
        assert_eq!(
            access
                .admits_path(&root.join("sibling/content/secret.md"))
                .unwrap_err(),
            NOT_FOUND,
            "{label}"
        );
        let sibling = root.join("sibling/content/dir");
        assert_eq!(
            access
                .lite_rows(Some(sibling.to_str().unwrap()))
                .unwrap_err(),
            NOT_FOUND,
            "{label}"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_view_listing_refuses_an_inherited_file_sharing_does_not_match() {
    let (_tmp, _outside, root) = view_tree();
    for (label, access) in view_pairs(&root) {
        let listed = assert_view_listing_is_todays(&access, "dir", label);
        assert!(!listed.contains_key("secret-in-dir.md"), "{label}");
        if access.own == root.join("child/content") {
            assert_eq!(
                access
                    .admits_path(&root.join("parent/content/dir/secret-in-dir.md"))
                    .unwrap_err(),
                NOT_FOUND,
                "{label}"
            );
        }
    }
}

#[cfg(unix)]
#[test]
fn a_denied_folder_lists_only_through_a_shared_descendant() {
    let (_tmp, _outside, root) = view_tree();
    let access = view_access(&root, "parent", "parent", "child");
    let listed = assert_view_listing_is_todays(&access, "", "parent view");
    assert_eq!(listed["shared-dir"]["kind"], "dir");
    assert!(!listed.contains_key("hidden-dir"));
    let shared: Vec<String> = assert_view_listing_is_todays(&access, "shared-dir", "parent view")
        .into_keys()
        .collect();
    assert_eq!(shared, ["shared.md"]);
    assert!(assert_view_listing_is_todays(&access, "hidden-dir", "parent view").is_empty());
}

#[cfg(unix)]
#[test]
fn a_view_listing_drops_hidden_names_odd_names_and_every_link() {
    let (_tmp, _outside, root) = view_tree();
    for (label, access) in &view_pairs(&root)[..4] {
        let listed = assert_view_listing_is_todays(access, "dir", label);
        for refused in [
            ".env",
            ".git",
            "a\\b.md",
            "linked.md",
            "escape.md",
            "outside.md",
            "dangling.md",
            "sub-link",
        ] {
            assert!(!listed.contains_key(refused), "{label}: {refused}");
        }
        for row in listed.values() {
            let path = Path::new(row["path"].as_str().unwrap());
            assert!(
                path.starts_with(root.join("child/content"))
                    || path.starts_with(root.join("parent/content")),
                "{label}: {row}"
            );
        }
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_view_listing_drops_a_name_that_is_not_utf8() {
    use std::os::unix::ffi::OsStrExt;
    let (_tmp, _outside, root) = view_tree();
    let name = std::ffi::OsStr::from_bytes(b"bad\xff.md");
    std::fs::write(root.join("child/content/dir").join(name), NOTES).unwrap();
    for (label, access) in view_pairs(&root) {
        let listed = assert_view_listing_is_todays(&access, "dir", label);
        assert!(listed.keys().all(|key| !key.starts_with("bad")), "{label}");
    }
}

#[cfg(unix)]
#[test]
fn a_folder_reached_through_a_link_lists_no_file() {
    let (_tmp, _outside, root) = view_tree();
    for (label, access) in &view_pairs(&root)[..4] {
        let listed = assert_view_listing_is_todays(access, "link-dir", label);
        assert!(
            listed.values().all(|row| row["kind"] == "dir"),
            "{label}: {listed:?}"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_view_listing_refuses_dot_dot_and_an_absolute_folder() {
    let (_tmp, outside, root) = view_tree();
    for (label, access) in view_pairs(&root) {
        for dir in [
            "..",
            "dir/../..",
            "../../sibling/content",
            outside.path().to_str().unwrap(),
        ] {
            assert_eq!(
                access.lite_rows(Some(dir)).unwrap_err(),
                NOT_FOUND,
                "{label}: {dir}"
            );
        }
    }
}

#[test]
fn an_unknown_caller_never_holds_a_view() {
    use crate::context_repo::caller_scope::CallerScope;
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    let view = crate::context_repo::inheritance::team_view(&root, "acme/ctx", "child");
    assert_eq!(
        CallerScope::Unknown
            .selected_view(view, "child")
            .err()
            .as_deref(),
        Some(crate::context_repo::caller_scope::MISSING)
    );
}

/// The parent's view calls each of its own files its own, while its child, the caller, is
/// refused the ones the parent doesn't share: the listing asks both and drops those.
#[cfg(unix)]
#[test]
fn a_parent_view_drops_what_its_child_caller_is_refused() {
    use crate::context_repo::inheritance::Admit;
    let (_tmp, _outside, root) = view_tree();
    let access = view_access(&root, "parent", "parent", "child");
    let secret = root.join("parent/content/secret.md");
    let view = access.view.as_ref().unwrap();
    assert_eq!(view.admits_path(&secret), Admit::Own);
    assert!(!access.caller.allows(&secret));
    let listed = assert_view_listing_is_todays(&access, "", "parent view");
    assert!(!listed.contains_key("secret.md"));
    assert!(listed.contains_key("shared.md"));
    let in_dir = assert_view_listing_is_todays(&access, "dir", "parent view");
    assert!(!in_dir.contains_key("secret-in-dir.md"));
    assert!(in_dir.contains_key("shared-in-dir.md"));
}

/// Today's view loop admits each row on its own: about eleven canonicalizes a row.
#[test]
fn todays_view_loop_canonicalizes_about_eleven_times_a_row() {
    use crate::context_repo::inheritance::CANONICALIZE_CALLS;
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    let root = root.canonicalize().unwrap();
    std::fs::create_dir(root.join("child/content/big")).unwrap();
    for n in 0..100 {
        std::fs::write(root.join(format!("child/content/big/{n}.md")), NOTES).unwrap();
    }
    let access = app_access(&root, Some("child"), "child");
    CANONICALIZES.take();
    CANONICALIZE_CALLS.with(|calls| calls.set(0));
    let rows = access.per_row_view_entries(Path::new("big")).unwrap();
    assert_eq!(rows.len(), 100);
    let per_row = (CANONICALIZES.take() + CANONICALIZE_CALLS.with(|calls| calls.replace(0))) / 100;
    assert!((9..=13).contains(&per_row), "{per_row} a row");
}

/// Swap the child team's `dir` for a link to `target` between the listing's rows and its folder
/// re-check.
#[cfg(unix)]
fn swap_team_folder_before_recheck(root: &Path, target: &Path) {
    let (dir, target) = (root.join("child/content/dir"), target.to_path_buf());
    BEFORE_FOLDER_RECHECK.set(Some(Box::new(move || {
        std::fs::rename(&dir, dir.with_file_name("dir-moved")).unwrap();
        std::os::unix::fs::symlink(&target, &dir).unwrap();
    })));
}

#[cfg(unix)]
#[test]
fn a_team_folder_swapped_for_a_link_to_another_team_mid_listing_lists_none_of_its_files() {
    let (_tmp, _outside, root) = view_tree();
    let access = app_access(&root, Some("child"), "child");
    swap_team_folder_before_recheck(&root, &root.join("sibling/content/dir"));
    let rows = access.lite_rows(Some("dir")).unwrap();
    assert!(BEFORE_FOLDER_RECHECK.take().is_none(), "the hook ran");
    // Listed per row again, through the link: no file of the other team's, and none of the
    // folder's own rows from before the swap; the parent's shared file is still listed.
    let names: Vec<&str> = rows
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["shared-in-dir.md"]);
    for row in &rows {
        let path = Path::new(row["path"].as_str().unwrap());
        assert!(!path.starts_with(root.join("sibling")), "{row}");
    }
    assert_eq!(rows, access.lite_rows(Some("dir")).unwrap());
}

#[cfg(unix)]
#[test]
fn a_team_folder_swapped_inside_the_team_mid_listing_is_listed_again_per_row() {
    let (_tmp, _outside, root) = view_tree();
    let access = app_access(&root, Some("child"), "child");
    std::fs::create_dir(root.join("child/content/other")).unwrap();
    std::fs::write(root.join("child/content/other/other.md"), STORY).unwrap();
    swap_team_folder_before_recheck(&root, &root.join("child/content/other"));
    let rows = access.lite_rows(Some("dir")).unwrap();
    assert!(BEFORE_FOLDER_RECHECK.take().is_none(), "the hook ran");
    assert!(rows.iter().all(|row| row["name"] != "story.md"));
    assert_eq!(rows, access.lite_rows(Some("dir")).unwrap());
    let relative = Path::new("dir");
    assert_eq!(
        access.entries(relative).unwrap(),
        access.per_row_view_entries(relative).unwrap()
    );
}

#[cfg(unix)]
#[test]
fn a_file_swapped_for_a_link_before_its_head_read_lists_without_a_head() {
    let (_tmp, _outside, root) = view_tree();
    let access = app_access(&root, Some("child"), "child");
    clear_row_meta(&root);
    let swapped = std::rc::Rc::new(std::cell::RefCell::new(None::<PathBuf>));
    let (seen, target) = (
        std::rc::Rc::clone(&swapped),
        root.join("sibling/content/dir/sibling.md"),
    );
    BEFORE_HEAD_READ.set(Some(Box::new(move |path: &Path| {
        std::fs::remove_file(path).unwrap();
        std::os::unix::fs::symlink(&target, path).unwrap();
        *seen.borrow_mut() = Some(path.to_path_buf());
    })));
    let rows = access.lite_rows(Some("dir")).unwrap();
    let swapped = swapped.borrow_mut().take().expect("a head was read");
    let name = swapped.file_name().unwrap().to_str().unwrap();
    let row = rows.iter().find(|row| row["name"] == name).unwrap();
    assert_eq!(row["kind"], "file", "{row}");
    for field in ["storyId", "title", "status"] {
        assert!(row.get(field).is_none(), "{field}: {row}");
    }
    // The next listing sees the link, and drops it.
    let rows = access.lite_rows(Some("dir")).unwrap();
    assert!(rows.iter().all(|row| row["name"] != name));
}

/// The canonicalizes a team's listing of its own folder makes, whatever the folder's size: the
/// caller's admission of the folder (the folder and the org root), the folder, the listing's
/// one org root, and the folder again after its rows; one to spare.
const VIEW_LISTING_CANONICALIZES: usize = 6;

#[cfg(unix)]
#[test]
fn a_teams_listing_canonicalizes_a_constant_number_of_times() {
    use crate::context_repo::inheritance::CANONICALIZE_CALLS;
    let (_tmp, root) = crate::context_repo::inheritance::test_fixture();
    let root = root.canonicalize().unwrap();
    let access = app_access(&root, Some("child"), "child");
    for files in [100, 200] {
        let dir = format!("big-{files}");
        std::fs::create_dir(root.join("child/content").join(&dir)).unwrap();
        for n in 0..files {
            std::fs::write(root.join(format!("child/content/{dir}/{n}.md")), NOTES).unwrap();
        }
        let canonicalizes = || {
            CANONICALIZES.take();
            CANONICALIZE_CALLS.with(|calls| calls.set(0));
            assert_eq!(access.lite_rows(Some(dir.as_str())).unwrap().len(), files);
            CANONICALIZES.take() + CANONICALIZE_CALLS.with(|calls| calls.replace(0))
        };
        for pass in ["cold", "warm"] {
            let made = canonicalizes();
            assert!(
                made <= VIEW_LISTING_CANONICALIZES,
                "{files} files, {pass}: {made}"
            );
        }
    }
}
