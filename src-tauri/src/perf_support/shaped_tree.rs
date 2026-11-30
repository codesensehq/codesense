// SPDX-License-Identifier: MIT
//! A generated content tree with the shape of a large team's context, for the
//! pipeline scan's tests and scale harness.
//!
//! The mix, by file count: 74% flat review-style folders (up to 2,500 docs
//! each, every one with frontmatter), 4% `source_repo` stories in epic folders
//! of 20 with a README each, and the rest docs: a quarter with no frontmatter
//! and a fifth `.html`, half of those with `cs:*` tags. The counts are exact,
//! so a test can assert read counts against [`ShapedTree::docs`].

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const REVIEW_SHARE_PCT: usize = 74;
const STORY_SHARE_PCT: usize = 4;
const REVIEWS_PER_FOLDER: usize = 2_500;
const STORIES_PER_EPIC: usize = 20;
const DOCS_PER_FOLDER: usize = 50;

/// A shaped tree written under a root the caller owns.
pub struct ShapedTree {
    root: PathBuf,
    stories: Vec<PathBuf>,
    docs: Vec<PathBuf>,
}

impl ShapedTree {
    /// Write `files` md/html files under `root`.
    pub fn write(root: &Path, files: usize) -> io::Result<Self> {
        let reviews = files * REVIEW_SHARE_PCT / 100;
        let story_count = files * STORY_SHARE_PCT / 100;
        let epics = story_count.div_ceil(STORIES_PER_EPIC);
        let other_docs = files.saturating_sub(reviews + story_count + epics);
        let mut tree = Self {
            root: root.to_path_buf(),
            stories: Vec::with_capacity(story_count),
            docs: Vec::with_capacity(files - story_count),
        };

        for i in 0..reviews {
            let dir = root
                .join("reviews")
                .join(format!("batch-{:03}", i / REVIEWS_PER_FOLDER));
            tree.put_doc(
                &dir,
                &format!("review-{i:06}.md"),
                &format!("---\ntitle: Review {i}\nstatus: done\n---\n# Review {i}\n\nNotes.\n"),
            )?;
        }

        for i in 0..story_count {
            let epic = i / STORIES_PER_EPIC;
            let dir = root.join("stories").join(format!("epic-{epic:03}"));
            if i % STORIES_PER_EPIC == 0 {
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

        for i in 0..other_docs {
            let dir = root
                .join("docs")
                .join(format!("area-{:03}", i / DOCS_PER_FOLDER));
            let (name, text) = match i % 20 {
                0 | 10 => (
                    format!("page-{i}.html"),
                    format!(
                        "<html><head><meta name=\"cs:title\" content=\"Page {i}\">\
                         </head><body></body></html>"
                    ),
                ),
                5 | 15 => (
                    format!("page-{i}.html"),
                    format!("<html><head><title>Page {i}</title></head><body></body></html>"),
                ),
                1 | 6 | 11 | 16 | 3 => (format!("note-{i}.md"), format!("# Note {i}\n")),
                _ => (
                    format!("doc-{i}.md"),
                    format!("---\ntitle: Doc {i}\n---\n# Doc {i}\n"),
                ),
            };
            tree.put_doc(&dir, &name, &text)?;
        }

        Ok(tree)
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

    fn put_doc(&mut self, dir: &Path, name: &str, text: &str) -> io::Result<()> {
        let path = write_file(dir, name, text)?;
        self.docs.push(path);
        Ok(())
    }
}

fn write_file(dir: &Path, name: &str, text: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let path = dir.join(name);
    fs::write(&path, text)?;
    Ok(path)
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
}
