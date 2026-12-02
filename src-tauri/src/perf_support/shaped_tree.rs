// SPDX-License-Identifier: MIT
//! A generated content tree with the shape of a large team's context, for the
//! pipeline scan's tests and scale harness.
//!
//! A [`ShapeMix`] spreads the files: review-style folders (every doc with
//! frontmatter), `source_repo` stories in epic folders with a README each, an
//! optional wide folder of docs, and the rest docs in folders of 50, cycling
//! through docs with and without frontmatter and `.html` with and without
//! `cs:*` tags. The counts are exact, so a test can assert read counts against
//! [`ShapedTree::docs`]. [`ShapedTree::edit`], [`ShapedTree::add`] and
//! [`ShapedTree::delete`] change docs the tree's seed picks.
//!
//! Every file it writes is [`settle`]d: backdated past the racy-clean window,
//! so a scan right after the tree is written stores what it reads, as it
//! would for a tree written earlier.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::content_engine::mtime_cache::RACY_WINDOW;

/// One kind of doc in a [`ShapeMix`]'s doc cycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocClass {
    /// Markdown with frontmatter.
    Doc,
    /// Markdown with no frontmatter.
    Plain,
    /// `.html` with a `cs:*` meta tag.
    TaggedHtml,
    /// `.html` with no `cs:*` tag.
    Html,
}

use DocClass::{Doc, Html, Plain, TaggedHtml};

/// The doc cycle both mixes use, by doc index: per 20 docs, 11 with
/// frontmatter, 5 without, 2 tagged `.html` and 2 untagged.
const DOC_CYCLE: [DocClass; 20] = [
    TaggedHtml, Plain, Doc, Plain, Doc, Html, Plain, Doc, Doc, Doc, //
    TaggedHtml, Plain, Doc, Doc, Doc, Html, Plain, Doc, Doc, Doc,
];

/// How a [`ShapedTree`] spreads its files. Shares are whole percents of the
/// file count, rounded down.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapeMix {
    /// Review-style folders and each one's share of the files.
    review_folders: Vec<(&'static str, usize)>,
    /// At most this many reviews per folder, in `batch-NNN` subfolders of the
    /// review folder; `None` keeps each review folder flat.
    reviews_per_folder: Option<usize>,
    story_pct: usize,
    stories_per_epic: usize,
    /// A wide folder of docs and its child count, filled before the other docs
    /// and capped at the docs left.
    wide_folder: Option<(&'static str, usize)>,
    docs_per_folder: usize,
    doc_cycle: &'static [DocClass],
}

impl ShapeMix {
    /// The mix [`ShapedTree::write`] has always written: 74% reviews in
    /// `reviews/batch-NNN` folders of 2,500, 4% stories in epics of 20.
    pub fn original() -> Self {
        Self {
            review_folders: vec![("reviews", 74)],
            reviews_per_folder: Some(2_500),
            story_pct: 4,
            stories_per_epic: 20,
            wide_folder: None,
            docs_per_folder: 50,
            doc_cycle: &DOC_CYCLE,
        }
    }

    /// A real large context's flat-folder shape: three flat review folders
    /// with 42%, 32% and 9% of the files, 4% stories in epics of 20, and one
    /// folder of 1,000 docs.
    pub fn measured() -> Self {
        Self {
            review_folders: vec![
                ("reviews/findings", 42),
                ("reviews/rounds", 32),
                ("reviews/notes", 9),
            ],
            reviews_per_folder: None,
            story_pct: 4,
            stories_per_epic: 20,
            wide_folder: Some(("docs/area-big", 1_000)),
            docs_per_folder: 50,
            doc_cycle: &DOC_CYCLE,
        }
    }

    /// The wide folder's path relative to the root, if the mix has one.
    pub fn wide_folder(&self) -> Option<&'static str> {
        self.wide_folder.map(|(dir, _)| dir)
    }

    /// The review folders, relative to the root, largest share first.
    pub fn review_folders(&self) -> Vec<&'static str> {
        let mut folders = self.review_folders.clone();
        folders.sort_by_key(|(_, pct)| std::cmp::Reverse(*pct));
        folders.into_iter().map(|(dir, _)| dir).collect()
    }

    /// The file counts `files` splits into under this mix.
    pub fn counts(&self, files: usize) -> ShapeCounts {
        let reviews: Vec<usize> = self
            .review_folders
            .iter()
            .map(|(_, pct)| files * pct / 100)
            .collect();
        let stories = files * self.story_pct / 100;
        let epics = stories.div_ceil(self.stories_per_epic);
        let docs = files.saturating_sub(reviews.iter().sum::<usize>() + stories + epics);
        let wide = self.wide_folder.map_or(0, |(_, n)| n.min(docs));
        ShapeCounts {
            reviews,
            stories,
            epics,
            wide,
            other_docs: docs - wide,
        }
    }

    fn doc_class(&self, index: usize) -> DocClass {
        self.doc_cycle[index % self.doc_cycle.len()]
    }
}

/// The per-class and per-folder counts of a mix at one size.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapeCounts {
    /// Reviews per review folder, in the mix's order.
    pub reviews: Vec<usize>,
    pub stories: usize,
    /// Epic folders, one README each.
    pub epics: usize,
    /// Docs in the wide folder.
    pub wide: usize,
    /// Docs in the `docs/area-NNN` folders.
    pub other_docs: usize,
}

/// A shaped tree written under a root the caller owns.
pub struct ShapedTree {
    root: PathBuf,
    stories: Vec<PathBuf>,
    docs: Vec<PathBuf>,
    rng: u64,
    added: usize,
}

impl ShapedTree {
    /// Write `files` md/html files under `root` in [`ShapeMix::original`].
    pub fn write(root: &Path, files: usize) -> io::Result<Self> {
        Self::write_with(root, files, &ShapeMix::original(), 0)
    }

    /// Write `files` md/html files under `root` in `mix`. The layout depends
    /// only on `files` and `mix`; `seed` picks the files the mutations change.
    pub fn write_with(root: &Path, files: usize, mix: &ShapeMix, seed: u64) -> io::Result<Self> {
        let counts = mix.counts(files);
        let mut tree = Self::from_parts(
            root.to_path_buf(),
            Vec::with_capacity(counts.stories),
            Vec::with_capacity(files - counts.stories),
            seed,
        );

        let mut i = 0;
        for ((folder, _), count) in mix.review_folders.iter().zip(&counts.reviews) {
            let folder = root.join(folder);
            for k in 0..*count {
                let dir = match mix.reviews_per_folder {
                    Some(per_folder) => folder.join(format!("batch-{:03}", k / per_folder)),
                    None => folder.clone(),
                };
                tree.put_doc(
                    &dir,
                    &format!("review-{i:06}.md"),
                    &format!("---\ntitle: Review {i}\nstatus: done\n---\n# Review {i}\n\nNotes.\n"),
                )?;
                i += 1;
            }
        }

        for i in 0..counts.stories {
            let epic = i / mix.stories_per_epic;
            let dir = root.join("stories").join(format!("epic-{epic:03}"));
            if i % mix.stories_per_epic == 0 {
                tree.put_doc(
                    &dir,
                    "README.md",
                    &format!("# Epic {epic}\n\n## Purpose\n\nGroups stories.\n"),
                )?;
            }
            let path = write_file(
                &dir,
                &format!("{i}-story.md"),
                &format!(
                    "---\ntype: story\nstory_id: SHAPE-{i}\nstatus: todo\n\
                     source_repo: org/repo\n---\n# Story {i}\n"
                ),
            )?;
            tree.stories.push(path);
        }

        for i in 0..counts.wide + counts.other_docs {
            let dir = match mix.wide_folder {
                Some((wide, _)) if i < counts.wide => root.join(wide),
                _ => root.join("docs").join(format!(
                    "area-{:03}",
                    (i - counts.wide) / mix.docs_per_folder
                )),
            };
            let (name, text) = match mix.doc_class(i) {
                TaggedHtml => (
                    format!("page-{i}.html"),
                    format!(
                        "<html><head><meta name=\"cs:title\" content=\"Page {i}\">\
                         </head><body></body></html>"
                    ),
                ),
                Html => (
                    format!("page-{i}.html"),
                    format!("<html><head><title>Page {i}</title></head><body></body></html>"),
                ),
                Plain => (format!("note-{i}.md"), format!("# Note {i}\n")),
                Doc => (
                    format!("doc-{i}.md"),
                    format!("---\ntitle: Doc {i}\n---\n# Doc {i}\n"),
                ),
            };
            tree.put_doc(&dir, &name, &text)?;
        }

        Ok(tree)
    }

    /// A tree over files already on disk: `stories` are the files a
    /// frontmatter cache indexes, `docs` every other file the scan reads.
    pub fn from_parts(root: PathBuf, stories: Vec<PathBuf>, docs: Vec<PathBuf>, seed: u64) -> Self {
        Self {
            root,
            stories,
            docs,
            // A fixed odd offset, so seed 0 still starts a full-period stream.
            rng: seed ^ 0x5DEE_CE66_D1CE_4E5B,
            added: 0,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The `source_repo` stories, the files a frontmatter cache indexes.
    pub fn stories(&self) -> &[PathBuf] {
        &self.stories
    }

    /// Every other file the scan reads: docs, html and epic READMEs.
    pub fn docs(&self) -> &[PathBuf] {
        &self.docs
    }

    /// Append a line to `n` docs the seed picks, so each one's content, size
    /// and stamp change. Returns the edited paths.
    pub fn edit(&mut self, n: usize) -> io::Result<Vec<PathBuf>> {
        let picked: Vec<PathBuf> = self
            .pick(n)
            .into_iter()
            .map(|i| self.docs[i].clone())
            .collect();
        for path in &picked {
            let mut text = fs::read(path)?;
            text.extend_from_slice(b"\nEdited.\n");
            fs::write(path, text)?;
            settle(path)?;
        }
        Ok(picked)
    }

    /// Write `n` new docs, each beside a doc the seed picks. Returns their paths.
    pub fn add(&mut self, n: usize) -> io::Result<Vec<PathBuf>> {
        let dirs: Vec<PathBuf> = self
            .pick(n)
            .into_iter()
            .filter_map(|i| self.docs[i].parent().map(Path::to_path_buf))
            .collect();
        let mut added = Vec::with_capacity(dirs.len());
        for dir in dirs {
            let k = self.added;
            self.added += 1;
            let path = write_file(
                &dir,
                &format!("added-{k:06}.md"),
                &format!("---\ntitle: Added {k}\n---\n# Added {k}\n"),
            )?;
            self.docs.push(path.clone());
            added.push(path);
        }
        Ok(added)
    }

    /// Delete `n` docs the seed picks. Returns their paths.
    pub fn delete(&mut self, n: usize) -> io::Result<Vec<PathBuf>> {
        let mut picked = self.pick(n);
        picked.sort_unstable_by(|a, b| b.cmp(a));
        let mut deleted = Vec::with_capacity(picked.len());
        for i in picked {
            let path = self.docs.swap_remove(i);
            fs::remove_file(&path)?;
            deleted.push(path);
        }
        Ok(deleted)
    }

    /// `n` distinct indexes into `docs`, never a directory's main doc, drawn
    /// from the seeded stream. Fewer when the tree has fewer such docs.
    fn pick(&mut self, n: usize) -> Vec<usize> {
        let eligible: Vec<usize> = (0..self.docs.len())
            .filter(|&i| !is_main_doc(&self.docs[i]))
            .collect();
        let n = n.min(eligible.len());
        let mut chosen = std::collections::BTreeSet::new();
        while chosen.len() < n {
            let r = self.next_random() as usize % eligible.len();
            chosen.insert(eligible[r]);
        }
        chosen.into_iter().collect()
    }

    /// splitmix64.
    fn next_random(&mut self) -> u64 {
        self.rng = self.rng.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.rng;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn put_doc(&mut self, dir: &Path, name: &str, text: &str) -> io::Result<()> {
        let path = write_file(dir, name, text)?;
        self.docs.push(path);
        Ok(())
    }
}

/// A README or index, which the scan reads as its folder's main doc.
fn is_main_doc(path: &Path) -> bool {
    path.file_stem()
        .and_then(|stem| stem.to_str())
        .is_some_and(|stem| {
            stem.eq_ignore_ascii_case("readme") || stem.eq_ignore_ascii_case("index")
        })
}

fn write_file(dir: &Path, name: &str, text: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let path = dir.join(name);
    fs::write(&path, text)?;
    settle(&path)?;
    Ok(path)
}

/// Backdate `path`'s mtime past the racy-clean window, so a cache stores the
/// next read of it. Each call is later than the last, so a rewrite still
/// moves the stamp.
pub fn settle(path: &Path) -> io::Result<()> {
    let past = SystemTime::now() - RACY_WINDOW * 2;
    fs::File::options()
        .write(true)
        .open(path)?
        .set_modified(past)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    /// Every file under `root` as (relative path with `/`, bytes), sorted by path.
    fn files_under(root: &Path) -> Vec<(String, Vec<u8>)> {
        let mut files = Vec::new();
        let mut dirs = vec![root.to_path_buf()];
        while let Some(dir) = dirs.pop() {
            for entry in fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    dirs.push(path);
                    continue;
                }
                let relative = path.strip_prefix(root).unwrap();
                let name: Vec<_> = relative
                    .components()
                    .map(|c| c.as_os_str().to_str().unwrap().to_owned())
                    .collect();
                files.push((name.join("/"), fs::read(&path).unwrap()));
            }
        }
        files.sort();
        files
    }

    /// SHA-256 over each file's path, a NUL, its byte length in decimal, a NUL
    /// and its bytes, in path order.
    fn digest(root: &Path) -> String {
        let mut hasher = Sha256::new();
        for (path, bytes) in files_under(root) {
            hasher.update(path.as_bytes());
            hasher.update(b"\0");
            hasher.update(bytes.len().to_string().as_bytes());
            hasher.update(b"\0");
            hasher.update(&bytes);
        }
        hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// `write`'s output is pinned: the digest was taken from `write(root, 1_000)`
    /// before the mix became configurable.
    #[test]
    fn write_keeps_its_output() {
        let tmp = tempfile::tempdir().unwrap();
        let tree = ShapedTree::write(tmp.path(), 1_000).unwrap();
        assert_eq!(tree.stories().len() + tree.docs().len(), 1_000);
        assert_eq!(files_under(tmp.path()).len(), 1_000);
        assert_eq!(
            digest(tmp.path()),
            "acd11e9e5b41eeaeafae2a6cffb9a7bbacacb8f98e411d324d3e8851ba698452"
        );
    }

    /// The files directly in `dir`.
    fn children(dir: &Path) -> usize {
        fs::read_dir(dir)
            .unwrap()
            .filter(|entry| entry.as_ref().unwrap().path().is_file())
            .count()
    }

    #[test]
    fn the_measured_mix_writes_exact_counts() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let mix = ShapeMix::measured();
        let tree = ShapedTree::write_with(root, 10_000, &mix, 7).unwrap();

        let counts = mix.counts(10_000);
        assert_eq!(
            counts,
            ShapeCounts {
                reviews: vec![4_200, 3_200, 900],
                stories: 400,
                epics: 20,
                wide: 1_000,
                other_docs: 280,
            }
        );
        assert_eq!(files_under(root).len(), 10_000);
        assert_eq!(tree.stories().len(), 400);
        assert_eq!(tree.docs().len(), 9_600);
        assert_eq!(children(&root.join("reviews/findings")), 4_200);
        assert_eq!(children(&root.join("reviews/rounds")), 3_200);
        assert_eq!(children(&root.join("reviews/notes")), 900);
        assert_eq!(children(&root.join("docs/area-big")), 1_000);
        assert_eq!(mix.wide_folder(), Some("docs/area-big"));
        assert_eq!(mix.review_folders()[0], "reviews/findings");
        for epic in 0..20 {
            let dir = root.join(format!("stories/epic-{epic:03}"));
            assert_eq!(children(&dir), 21, "20 stories and a README in {dir:?}");
        }
        // 280 other docs in folders of 50: five full and one of 30.
        for area in 0..5 {
            assert_eq!(children(&root.join(format!("docs/area-{area:03}"))), 50);
        }
        assert_eq!(children(&root.join("docs/area-005")), 30);
        assert!(!root.join("docs/area-006").exists());

        // The 1,280 docs cycle through the classes, 64 times round.
        let names: Vec<String> = files_under(&root.join("docs"))
            .into_iter()
            .map(|(path, _)| path)
            .collect();
        let tagged = files_under(&root.join("docs"))
            .iter()
            .filter(|(_, bytes)| String::from_utf8_lossy(bytes).contains("cs:title"))
            .count();
        let html = names.iter().filter(|n| n.ends_with(".html")).count();
        let plain = names.iter().filter(|n| n.contains("/note-")).count();
        let with_frontmatter = names.iter().filter(|n| n.contains("/doc-")).count();
        assert_eq!(
            (tagged, html - tagged, plain, with_frontmatter),
            (128, 128, 320, 704)
        );
    }

    #[test]
    fn the_same_seed_writes_the_same_tree() {
        let (a, b, c) = (
            tempfile::tempdir().unwrap(),
            tempfile::tempdir().unwrap(),
            tempfile::tempdir().unwrap(),
        );
        let mix = ShapeMix::measured();
        let mut first = ShapedTree::write_with(a.path(), 2_000, &mix, 7).unwrap();
        let mut second = ShapedTree::write_with(b.path(), 2_000, &mix, 7).unwrap();
        ShapedTree::write_with(c.path(), 2_000, &mix, 8).unwrap();
        assert_eq!(files_under(a.path()), files_under(b.path()));
        assert_eq!(
            files_under(a.path()),
            files_under(c.path()),
            "the seed picks mutations only"
        );

        let relative = |root: &Path, paths: Vec<PathBuf>| -> Vec<PathBuf> {
            paths
                .iter()
                .map(|p| p.strip_prefix(root).unwrap().to_path_buf())
                .collect()
        };
        assert_eq!(
            relative(a.path(), first.edit(5).unwrap()),
            relative(b.path(), second.edit(5).unwrap())
        );
        assert_eq!(
            relative(a.path(), first.add(5).unwrap()),
            relative(b.path(), second.add(5).unwrap())
        );
        assert_eq!(
            relative(a.path(), first.delete(5).unwrap()),
            relative(b.path(), second.delete(5).unwrap())
        );
        assert_eq!(files_under(a.path()), files_under(b.path()));
    }

    fn stamp(path: &Path) -> (u128, u64) {
        let meta = fs::metadata(path).unwrap();
        let mtime = meta
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        (mtime, meta.len())
    }

    #[test]
    fn mutations_touch_exactly_n_non_story_docs() {
        let tmp = tempfile::tempdir().unwrap();
        let mix = ShapeMix::measured();
        let mut tree = ShapedTree::write_with(tmp.path(), 2_000, &mix, 7).unwrap();
        let stories = tree.stories().to_vec();
        let story_bytes: Vec<Vec<u8>> = stories.iter().map(|s| fs::read(s).unwrap()).collect();
        let before = files_under(tmp.path()).len();

        let docs: Vec<PathBuf> = tree.docs().to_vec();
        let stamps: Vec<_> = docs.iter().map(|d| stamp(d)).collect();
        let edited = tree.edit(5).unwrap();
        assert_eq!(edited.len(), 5);
        for path in &edited {
            assert!(!stories.contains(path) && !is_main_doc(path));
            let i = docs.iter().position(|d| d == path).unwrap();
            assert_ne!(stamp(path), stamps[i], "{path:?}'s stamp changed");
        }
        let unchanged = docs
            .iter()
            .zip(&stamps)
            .filter(|(d, s)| stamp(d) == **s)
            .count();
        assert_eq!(unchanged, docs.len() - 5, "only the edited docs changed");

        let added = tree.add(5).unwrap();
        assert_eq!(added.len(), 5);
        assert!(added.iter().all(|p| p.is_file() && tree.docs().contains(p)));
        assert_eq!(files_under(tmp.path()).len(), before + 5);

        let deleted = tree.delete(5).unwrap();
        assert_eq!(deleted.len(), 5);
        for path in &deleted {
            assert!(!path.exists() && !tree.docs().contains(path));
            assert!(!stories.contains(path) && !is_main_doc(path));
        }
        assert_eq!(files_under(tmp.path()).len(), before);
        assert_eq!(tree.stories(), &stories[..]);
        let after: Vec<Vec<u8>> = stories.iter().map(|s| fs::read(s).unwrap()).collect();
        assert_eq!(after, story_bytes, "stories are never touched");
    }

    #[test]
    fn different_seeds_pick_different_docs() {
        let tmp = tempfile::tempdir().unwrap();
        let mut seven =
            ShapedTree::write_with(tmp.path(), 2_000, &ShapeMix::measured(), 7).unwrap();
        // The same files under seed 8, so only the seed differs.
        let mut eight = ShapedTree::from_parts(
            tmp.path().to_path_buf(),
            seven.stories().to_vec(),
            seven.docs().to_vec(),
            8,
        );
        assert_ne!(seven.pick(5), eight.pick(5));
        assert_ne!(seven.pick(5), eight.pick(5));
    }
}
