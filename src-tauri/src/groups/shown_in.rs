// SPDX-License-Identifier: MIT
//! One workspace or group shows in one window at a time. Which window shows a group file is the
//! window registry's: a window shows a file while its entry's `layoutRef` is the file's
//! [`layout_ref`]. [`show`] puts a file in a window, and refuses with `shownIn`, naming the
//! window, while another window shows it; both windows then keep what they show.
//!
//! Nothing here writes the group store or `groups/index.json`: the registry is the one record of
//! which window shows what. The registry's lock is taken for each read and released before
//! `set_layout`, which takes it again.

use serde_json::json;

use super::commands::GroupFileRef;
use super::verb::{Fix, RefusalReason, Reply};
use crate::windows::registry::{Locked, WindowHost, WindowRegistry};

/// The Layout id of the group file `file` of the context repo `org`, as a window's `layoutRef`
/// holds it: the layout client's file key (`<org>:<file id>`).
pub fn layout_ref(org: &str, file: &GroupFileRef) -> String {
    format!("{org}:{}", file.id)
}

/// The number of the window, other than `here`, that shows `layout`; `None` when no other
/// window does.
pub fn shown_in(registry: &Locked<'_>, here: &str, layout: &str) -> Option<u32> {
    let holder = Locked::layout_holder(registry, layout)?;
    if holder == here {
        return None;
    }
    Locked::number_of(registry, &holder)
}

/// Shows `layout` in the window `here`. Refused with `shownIn` while another window shows it,
/// with that window's number as the fix; nothing changes then.
pub fn show(
    registry: &WindowRegistry,
    host: &impl WindowHost,
    here: &str,
    layout: String,
) -> Result<Reply, String> {
    let elsewhere = shown_in(&WindowRegistry::locked(registry), here, &layout);
    if let Some(window) = elsewhere {
        return Ok(refused(Some(window)));
    }
    let outcome =
        WindowRegistry::set_layout(registry, host, here, here, Some(Clone::clone(&layout)))?;
    match outcome.focused {
        // Another window took it between the read and the set; the registry changed nothing.
        Some(holder) => Ok(refused(Locked::number_of(
            &WindowRegistry::locked(registry),
            &holder,
        ))),
        None => Ok(Reply::Ok {
            result: json!({ "layoutRef": layout }),
        }),
    }
}

fn refused(window: Option<u32>) -> Reply {
    Reply::refused(
        RefusalReason::ShownIn,
        Option::map(window, |n| Fix::Windows { windows: vec![n] }),
    )
}

#[cfg(test)]
#[path = "shown_in_tests.rs"]
mod tests;
