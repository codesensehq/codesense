// SPDX-License-Identifier: MIT
//! The app's windows: the registry of every window and the items they show (`registry`,
//! `item_key`, `commands`), the `main` label and the one window a reply goes to (`label`), how
//! long a new window may take to paint before it counts as failed (`pending_timeout`), moving an
//! item from one window to another (`moves`), a window's claim of a tile body it shows (`claims`), an open from a satellite that lands in `main` (`open_in_main`), opening a group or workspace in a window of its own (`open`), which terminals may move (`terminal_refusal`), the
//! commands only `main` may call (`command_acl`), the app-state keys a satellite may patch
//! (`app_state_patch`), the one sender of file changes, to the windows that show them
//! (`router`), the one way items come back to `main` from a window that is going away
//! (`returns`), the satellites' saved state with its one writer and the quit and boot steps
//! (`persist`), the one choice of the window an action lands in (`target`), the focused window a
//! menu click goes to (`focus`), the one way to bring a window forward (`focus_cmd`), the one
//! window snapshot (`snapshot`), the app's own hides and shows of a window (`shown`), and the one check of whether a window is a person's (`human`).
//! Webdriver builds add the two-window e2e driver's commands (`e2e`).

pub mod app_state_patch;
pub mod claims;
pub mod command_acl;
pub mod commands;
#[cfg(feature = "e2e-webdriver")]
pub mod e2e;
pub mod focus;
pub mod finder_open;
pub mod focus_cmd;
pub mod human;
pub mod item_key;
pub mod label;
pub mod lifecycle;
pub mod move_targets;
pub mod moves;
pub mod open;
pub mod open_in_main;
pub mod pending_timeout;
pub mod persist;
pub mod placement;
pub mod placement_macos;
pub mod registry;
pub mod returns;
pub mod router;
pub mod shown;
pub mod snapshot;
pub mod target;
#[allow(dead_code)] // called by the up-front move check once terminal tiles move
pub mod terminal_refusal;

pub use label::{emit_to_owner, is_main, main_window, MAIN_LABEL};
