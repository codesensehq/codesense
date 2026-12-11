// SPDX-License-Identifier: MIT
//! A file a page opens that the clone here lacks is read from the team's remote after a
//! fetch, and the clone itself never changes.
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

struct Fx {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    /// This Mac's clone; its team content root is `team/content`.
    clone: PathBuf,
    /// Another person's clone, which pushes to the remote.
    other: PathBuf,
    roots: Vec<IndexRoot>,
}

impl Fx {
    fn content(&self) -> PathBuf {
        self.clone.join("team/content")
    }
    fn page(&self) -> String {
        path_str(&self.content().join("inbox.html"))
    }
    /// A file someone else merged on the remote after this Mac's clone last pulled.
    fn merge_upstream(&self, rel: &str, bytes: &[u8]) {
        let file = self.other.join("team/content").join(rel);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, bytes).unwrap();
        git(&self.other, &["add", "-A"]);
        git(&self.other, &["commit", "-qm", "merged"]);
        git(&self.other, &["push", "-q", "origin", "main"]);
    }
    fn read(&self, path: &str) -> Result<UpstreamFile, String> {
        resolve_upstream_file(
            &self.home,
            &self.roots,
            &self.page(),
            path,
            None,
            &Default::default(),
        )
    }
}

fn fx() -> Fx {
    let tmp = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(tmp.path()).unwrap();
    let (remote, seed, clone, other, home) = (
        base.join("remote.git"),
        base.join("seed"),
        base.join("clone"),
        base.join("other"),
        base.join("home"),
    );
    std::fs::create_dir_all(&home).unwrap();
    git(&base, &["init", "-q", "--bare", "-b", "main", "remote.git"]);
    std::fs::create_dir_all(seed.join("team/content")).unwrap();
    std::fs::write(seed.join("team/content/inbox.html"), "<p>inbox</p>").unwrap();
    git(&base, &["init", "-q", "-b", "main", "seed"]);
    git(&seed, &["add", "-A"]);
    git(&seed, &["commit", "-qm", "seed"]);
    let url = format!("file://{}", path_str(&remote));
    git(&seed, &["remote", "add", "origin", &url]);
    git(&seed, &["push", "-q", "origin", "main"]);
    git(&base, &["clone", "-q", &url, "clone"]);
    git(&base, &["clone", "-q", &url, "other"]);
    let roots = vec![IndexRoot {
        dir: clone.join("team/content"),
        org: Some("acme".into()),
        team: Some("team".into()),
        layer: Layer::Team,
    }];
    Fx {
        _tmp: tmp,
        home,
        clone,
        other,
        roots,
    }
}

#[test]
fn a_file_merged_on_the_remote_is_read_from_there_and_the_clone_stays_as_it_was() {
    let f = fx();
    f.merge_upstream("design/mockup.html", b"<h1>mockup</h1>");
    let before = head(&f.clone);
    // The ordinary open finds it missing here.
    assert!(
        resolve_open_target(&f.roots, &f.page(), "design/mockup.html", None)
            .unwrap_err()
            .starts_with("not-found:")
    );
    let got = f.read("design/mockup.html").unwrap();
    assert_eq!(got.text, "<h1>mockup</h1>");
    assert_eq!(got.branch, "origin/main");
    assert_eq!(
        got.target.path,
        path_str(&f.content().join("design/mockup.html"))
    );
    assert_eq!(
        (got.target.org.as_str(), got.target.team.as_str()),
        ("acme", "team")
    );
    // Fetch only: the branch, the working tree and the index are untouched.
    assert_eq!(head(&f.clone), before);
    assert!(!f.content().join("design/mockup.html").exists());
    let status = Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(&f.clone)
        .output()
        .unwrap();
    assert!(status.stdout.is_empty());
}

#[test]
fn a_file_missing_on_the_remote_too_is_not_found() {
    let f = fx();
    let err = f.read("design/nowhere.html").unwrap_err();
    assert!(err.starts_with("not-found:"), "{err}");
}

#[test]
fn a_file_on_this_mac_is_opened_here_not_from_the_remote() {
    let f = fx();
    assert!(f.read("inbox.html").unwrap_err().starts_with("refused:"));
}

#[test]
fn only_text_is_shown_from_the_remote() {
    let f = fx();
    f.merge_upstream("design/logo.bin", &[0u8, 159, 146, 150]);
    let err = f.read("design/logo.bin").unwrap_err();
    assert!(
        err.starts_with("refused:") && err.contains("only text files"),
        "{err}"
    );
}

#[test]
fn the_content_root_rules_still_hold() {
    let f = fx();
    assert!(f
        .read("../../escape.md")
        .unwrap_err()
        .starts_with("refused:"));
    assert!(f.read("").unwrap_err().starts_with("refused:"));
}
