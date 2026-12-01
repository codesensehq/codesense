// SPDX-License-Identifier: MIT
//! The file view's open path without an app, for the scan scale harness: the first paint, the
//! fill that completes it, and one edit landing on the settled view.
use super::{apply, begin_fill, compute, reset, update, FileView, FillState};
use crate::commands::file_surface::{self, ContentAccess, ListFiles};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

/// A file view on a content root.
pub(crate) struct View(FileView);

impl View {
    /// The rows the view holds: its own and every folder listing the fill brought.
    pub(crate) fn rows(&self) -> usize {
        self.0.rows.len()
            + self
                .0
                .folder_rows
                .values()
                .map(BTreeMap::len)
                .sum::<usize>()
    }
}

/// First paint: the root's entries, with no summaries or tints.
pub(crate) fn paint(access: &ContentAccess) -> View {
    let mut view = FileView {
        access: access.clone(),
        args: ListFiles::default(),
        team_key: String::new(),
        root: PathBuf::new(),
        rows: BTreeMap::new(),
        folder_rows: BTreeMap::new(),
        fill: FillState::needing(false),
    };
    reset(&mut view);
    View(view)
}

/// Run fills until the view needs none: each folder's summary and the tints.
pub(crate) fn fill(view: &mut View) {
    while view.0.fill.needed {
        let job = begin_fill(&mut view.0);
        let fill = compute(&job);
        apply(&mut view.0, fill);
    }
}

/// The path of a file the view lists: a child folder's first, else the root's.
pub(crate) fn a_listed_file(view: &View) -> Option<PathBuf> {
    view.0
        .folder_rows
        .values()
        .flat_map(BTreeMap::values)
        .chain(view.0.rows.values())
        .find(|row| !file_surface::is_folder(row))
        .and_then(|row| match &row["path"] {
            serde_json::Value::String(path) => Some(PathBuf::from(path)),
            _ => None,
        })
}

/// Apply an event on `physical`, a file under the view's root.
pub(crate) fn edit(view: &mut View, physical: &Path) -> Result<(), String> {
    let logical = view.0.access.logical_path(physical)?;
    update(
        &mut view.0,
        &BTreeMap::from([(physical.to_path_buf(), logical)]),
    );
    Ok(())
}
