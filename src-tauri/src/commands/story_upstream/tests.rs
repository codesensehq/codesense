// SPDX-License-Identifier: MIT
//! A story merged on the team's remote but not yet pulled is found there by its id, and the
//! clone itself never changes.
use super::*;
use std::process::Command;

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn head(dir: &Path) -> String {
    let repo = git2::Repository::open(dir).unwrap();
    let head = git2::Repository::head(&repo).unwrap();
    let commit = git2::Reference::peel_to_commit(&head).unwrap();
    git2::Oid::to_string(&git2::Commit::id(&commit))
}

fn story(id: &str) -> String {
    format!("---\ntype: story\nstatus: todo\nstory_id: {id}\nsource_repo: acme/app\n---\n# Story {id}\n")
}

struct Fx {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    /// This Mac's clone: the org root, its teams directly under it.
    clone: PathBuf,
    other: PathBuf,
}

impl Fx {
    /// Files someone else merged on the remote after this Mac's clone last pulled.
    fn merge_upstream(&self, files: &[(&str, &str)]) {
        for (rel, text) in files {
            let file = self.other.join(rel);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, text).unwrap();
        }
        git(&self.other, &["add", "-A"]);
        git(&self.other, &["commit", "-qm", "merged"]);
        git(&self.other, &["push", "-q", "origin", "main"]);
    }
    fn find(&self, id: &str) -> Result<UpstreamStory, String> {
        find_upstream_story(&self.home, &self.clone, "acme", id)
    }
}

fn fx() -> Fx {
    let tmp = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(tmp.path()).unwrap();
    let (seed, clone, other, home) = (
        base.join("seed"),
        base.join("clone"),
        base.join("other"),
        base.join("home"),
    );
    std::fs::create_dir_all(&home).unwrap();
    git(&base, &["init", "-q", "--bare", "-b", "main", "remote.git"]);
    std::fs::create_dir_all(seed.join("core/content")).unwrap();
    std::fs::write(seed.join("core/content/inbox.md"), "# inbox\n").unwrap();
    git(&base, &["init", "-q", "-b", "main", "seed"]);
    git(&seed, &["add", "-A"]);
    git(&seed, &["commit", "-qm", "seed"]);
    let url = format!("file://{}", path_str(&base.join("remote.git")));
    git(&seed, &["remote", "add", "origin", &url]);
    git(&seed, &["push", "-q", "origin", "main"]);
    git(&base, &["clone", "-q", &url, "clone"]);
    git(&base, &["clone", "-q", &url, "other"]);
    Fx {
        _tmp: tmp,
        home,
        clone,
        other,
    }
}

#[test]
fn a_story_merged_on_the_remote_is_found_by_its_id_and_the_clone_stays_as_it_was() {
    let f = fx();
    f.merge_upstream(&[
        ("core/content/stories/apps/plan.md", &story("SW-OTHER-1")),
        ("core/content/stories/apps/cursor.md", &story("SW-REMOTE-1")),
    ]);
    let before = head(&f.clone);
    let got = f.find("SW-REMOTE-1").unwrap();
    assert_eq!(got.team, "core");
    assert_eq!(got.org, "acme");
    assert_eq!(
        got.path,
        path_str(&f.clone.join("core/content/stories/apps/cursor.md"))
    );
    assert_eq!(got.content_root, path_str(&f.clone.join("core/content")));
    assert_eq!(got.branch, "origin/main");
    assert_eq!(got.text, story("SW-REMOTE-1"));
    // Fetch only: the branch, the working tree and the index are untouched.
    assert_eq!(head(&f.clone), before);
    assert!(!f.clone.join("core/content/stories").exists());
    let status = Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(&f.clone)
        .output()
        .unwrap();
    assert!(status.stdout.is_empty());
}

#[test]
fn a_story_missing_on_the_remote_too_is_unavailable() {
    let f = fx();
    f.merge_upstream(&[("core/content/stories/a.md", &story("SW-OTHER-1"))]);
    let err = f.find("SW-NOWHERE-9").unwrap_err();
    assert!(
        err.starts_with("unavailable: no managed story with id 'SW-NOWHERE-9'"),
        "{err}"
    );
}

#[test]
fn only_team_content_is_searched_as_the_local_scan_searches_it() {
    let f = fx();
    f.merge_upstream(&[
        ("_codesense/content/a.md", &story("SW-HIDDEN-1")),
        ("worktrees/x/content/b.md", &story("SW-HIDDEN-2")),
        ("core/notes/c.md", &story("SW-HIDDEN-3")),
    ]);
    for id in ["SW-HIDDEN-1", "SW-HIDDEN-2", "SW-HIDDEN-3"] {
        assert!(f.find(id).unwrap_err().starts_with("unavailable:"), "{id}");
    }
}

#[test]
fn a_blank_id_finds_nothing() {
    let f = fx();
    assert!(f.find("  ").unwrap_err().starts_with("unavailable:"));
}
