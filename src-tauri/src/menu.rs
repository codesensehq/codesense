// SPDX-License-Identifier: MIT
//! macOS menu bar for C.16.
//!
//! Menu structure: `CodeSense | File | Edit | View | Go | Window | Help`. The `File` menu is the
//! tiles' alone (it holds Send to Workspace…), so it is left out with them off. The app (`CodeSense`)
//! submenu hosts `Settings…` between About and Services, per macOS
//! HIG. The hardcoded item ids in `MENU_ITEMS` mirror `SHORTCUT_ACTIONS`
//! in `src/shared/lib/shortcuts/registry.ts` and MUST stay in sync.
//!
//! The `Go` submenu additionally carries a registry-driven nav section:
//! the frontend derives the curated nav commands from `NAV_AXES` and
//! pushes them (id + label + effective accelerator) on every
//! `rebuild_menu`, mirroring how `View → Panels` is pushed. These are
//! NOT in `MENU_ITEMS` — there is no hardcoded Rust duplicate of a nav
//! label or keystroke — so rebinding/relabelling a nav command in
//! Settings updates the menu on the next rebuild with no Rust change.
//! The pushed nav group renders above the hardcoded org switcher.
//!
//! Accelerators ARE displayed — each item shows the user's current
//! effective keystroke. The menu is rebuilt whenever the user rebinds
//! a shortcut in Settings via the `rebuild_menu` Tauri command, so
//! the displayed accelerators never go stale.
//!
//! The `Window` menu follows `Go`: `WINDOW_MENU_ITEMS` (macOS's own Minimize, Zoom and Bring All
//! to Front), and [`install_menu`] makes it the app's windows menu, so macOS lists every open
//! window there, focuses the one chosen and cycles them with ⌘`. Every menu goes in through
//! [`install_menu`], at startup and on each `rebuild_menu`.
//!
//! A `MENU_ITEMS` label is the default: the frontend pushes the label of an
//! item whose name follows app state (Cmd+J's, with the tiles flag on) in
//! `labels` on every `rebuild_menu`, and that label wins.
//!
//! Click handling: every custom item emits the same `menu:action`
//! event with the item's id as payload. The frontend has a single
//! listener that dispatches via the TS registry's `run()`.

use std::collections::HashMap;
use tauri::{AppHandle, Runtime};

#[cfg(target_os = "macos")]
use tauri::menu::{
    CheckMenuItemBuilder, Menu, MenuBuilder, MenuEvent, MenuItemBuilder, MenuItemKind,
    SubmenuBuilder,
};

/// SW-RP-1: one entry in the registry-driven `View → Panels` submenu. The
/// frontend panel registry supplies these on every `rebuild_menu` call;
/// `checked` reflects whether the panel is currently present in the layout.
/// The menu item id is `panel:<id>` so `on_event`/the frontend router can
/// distinguish a panel toggle from a shortcut action.
#[derive(serde::Deserialize)]
pub struct PanelMenuEntry {
    pub id: String,
    pub label: String,
    pub checked: bool,
}

/// One entry in the registry-driven `Go` nav section. The frontend derives these
/// from `NAV_AXES` on every `rebuild_menu` call and supplies each id's live
/// effective `accelerator` (already in Tauri accelerator grammar), so rebinding
/// or relabelling a nav command in Settings updates the menu with no Rust change.
/// The item id is the plain registry action id (e.g. `viewer.cycle-workspace-next`),
/// so clicking it dispatches through the same `menu:action` → registry path as any
/// other shortcut item.
#[derive(serde::Deserialize)]
pub struct NavMenuEntry {
    pub id: String,
    pub label: String,
    pub accelerator: String,
}

/// Canonical (id, label, default_accelerator) triples for every
/// menu-mirrored shortcut. Mirrors `SHORTCUT_ACTIONS` in
/// `src/shared/lib/shortcuts/registry.ts`. The Rust unit test asserts
/// the full set + uniqueness.
///
/// The `CmdOrCtrl+…` strings are Tauri's cross-platform accelerator
/// form (macOS renders `⌘`, elsewhere `Ctrl`).
pub const MENU_ITEMS: &[(&str, &str, &str)] = &[
    ("settings.open", "Settings…", "CmdOrCtrl+,"),
    ("viewer.toggle-terminal", "Toggle Terminal", "CmdOrCtrl+\\"),
    (
        "viewer.toggle-right-pane",
        "Toggle Right Pane",
        "CmdOrCtrl+J",
    ),
    // View → Chat with tiles on: the Inbox wherever it is. A native item, so ⇧⌘I reaches it from a
    // Browser page too, whose view keeps plain ⌘ chords from the window's listeners.
    ("viewer.toggle-inbox-rollup", "Chat", "CmdOrCtrl+Shift+I"),
    // The file area and the window's regions, with tiles on: ⌥⌘B hides or shows the area (its
    // label follows the area, pushed), ⇧⌘S sends its shown tab (also in File), F6 and ⇧F6 move
    // focus between the regions.
    (
        "viewer.toggle-file-area",
        "Hide File Area",
        "CmdOrCtrl+Alt+B",
    ),
    (
        "viewer.send-to-workspace",
        "Send to Workspace…",
        "CmdOrCtrl+Shift+S",
    ),
    // ⌘N with tiles on: a new empty note, opened as its own tab.
    ("viewer.new-note", "New Note", "CmdOrCtrl+N"),
    ("viewer.focus-landmark-next", "Next Region", "F6"),
    ("viewer.focus-landmark-prev", "Previous Region", "Shift+F6"),
    (
        "viewer.toggle-pane-full-screen",
        "Toggle Pane Full Screen",
        "",
    ),
    // SW-EW-35: full-screen / console toggle (rebindable). Replaced the dead
    // `nav.switch-workspace` entry (retired from the TS registry in SW-EW-33 —
    // it emitted a `menu:action` with no `run()` handler).
    (
        "viewer.toggle-console",
        "Toggle Console",
        "CmdOrCtrl+Shift+\\",
    ),
    // View → Dashboard: the focused story's dashboard (a toast says why when none is in focus).
    ("viewer.open-story-dashboard", "Dashboard", ""),
    // View → Show Agents Dock: the classic Agents dock back on screen (gone with the bottom slot).
    ("viewer.show-agents-dock", "Show Agents Dock", ""),
    ("nav.switch-org", "Switch Context Repo", "CmdOrCtrl+Shift+O"),
    // View → Show Main Window: the way back to a `main` hidden while a satellite is open.
    ("window.show-main", "Show Main Window", ""),
    // Help → CodeSense Help: opens the CodeSense docs as a tile. No default key.
    ("help.docs", "CodeSense Help", ""),
];

/// One item of the `Window` menu. Each is a predefined macOS item: the OS runs it, so no
/// `menu:action` is sent and no registry action mirrors it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowMenuItem {
    Minimize,
    Zoom,
    BringAllToFront,
}

impl WindowMenuItem {
    pub const fn menu_text(self) -> &'static str {
        match self {
            WindowMenuItem::Minimize => "Minimize",
            WindowMenuItem::Zoom => "Zoom",
            WindowMenuItem::BringAllToFront => "Bring All to Front",
        }
    }
}

/// The `Window` menu's own items, in order. macOS adds the open windows below them.
pub const WINDOW_MENU_ITEMS: &[WindowMenuItem] = &[
    WindowMenuItem::Minimize,
    WindowMenuItem::Zoom,
    WindowMenuItem::BringAllToFront,
];

/// The `Window` submenu's id, so [`install_menu`] finds it in the built menu.
pub const WINDOW_SUBMENU_ID: &str = "window-menu";

/// Look up a MENU_ITEMS entry by id. Used by `build_item` to resolve
/// label + default accelerator from a single source.
#[cfg(target_os = "macos")]
fn lookup(id: &str) -> (&'static str, &'static str) {
    for (candidate, label, default_accel) in MENU_ITEMS {
        if *candidate == id {
            return (label, default_accel);
        }
    }
    // This panic is unreachable in practice — all callers pass ids
    // from MENU_ITEMS. A missing id indicates a coding mistake.
    panic!("menu: unknown item id {id:?}");
}

/// The label `id`'s menu item shows: the one the frontend pushed, else its
/// `MENU_ITEMS` default. A pushed blank label keeps the default.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn item_label<'a>(id: &str, default: &'a str, labels: &'a HashMap<String, String>) -> &'a str {
    match labels.get(id) {
        Some(label) if !label.trim().is_empty() => label.as_str(),
        _ => default,
    }
}

/// What a rebuild sets on the `MENU_ITEMS` items, by id: the user's
/// accelerator overrides and the labels the frontend pushed.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
struct ItemSettings<'a> {
    overrides: &'a HashMap<String, String>,
    labels: &'a HashMap<String, String>,
}

/// Build a single menu item with its label and the user's effective
/// accelerator. Falls back to the default when the override fails to parse
/// (Tauri validates accelerator strings at build time).
#[cfg(target_os = "macos")]
fn build_item<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    settings: ItemSettings<'_>,
) -> tauri::Result<tauri::menu::MenuItem<R>> {
    let (default_label, default_accel) = lookup(id);
    let label = item_label(id, default_label, settings.labels);
    let user_accel = settings.overrides.get(id).map(String::as_str);

    // An empty override means the person cleared the chord (or a dashboard
    // command took it), so the menu must not keep firing it.
    if user_accel == Some("") {
        return MenuItemBuilder::with_id(id, label).build(app);
    }
    if let Some(accel) = user_accel {
        match MenuItemBuilder::with_id(id, label)
            .accelerator(accel)
            .build(app)
        {
            Ok(item) => return Ok(item),
            Err(e) => {
                log::warn!(
                    target: "menu",
                    "menu: override accelerator {accel:?} for {id} failed ({e}); falling back to default"
                );
            }
        }
    }

    let item = MenuItemBuilder::with_id(id, label);
    if default_accel.is_empty() {
        item.build(app)
    } else {
        item.accelerator(default_accel).build(app)
    }
}

/// SW-RP-1: build the registry-driven `Panels` submenu of checkable items.
/// Item id is `panel:<id>`; toggling emits `menu:action` like any other item.
#[cfg(target_os = "macos")]
fn build_panels_submenu<R: Runtime>(
    app: &AppHandle<R>,
    panels: &[PanelMenuEntry],
) -> tauri::Result<tauri::menu::Submenu<R>> {
    let items = panels
        .iter()
        .map(|p| {
            CheckMenuItemBuilder::with_id(format!("panel:{}", p.id), &p.label)
                .checked(p.checked)
                .build(app)
        })
        .collect::<tauri::Result<Vec<_>>>()?;
    let mut builder = SubmenuBuilder::new(app, "Panels");
    for item in &items {
        builder = builder.item(item);
    }
    builder.build()
}

/// Build the registry-driven nav items for the `Go` submenu. Each item carries
/// the effective accelerator the frontend pushed. A pushed accelerator that
/// fails to parse is dropped for that item (built label-only) rather than
/// failing the whole menu — the keyboard handler remains authoritative for
/// dispatch regardless of whether the menu renders the hint.
#[cfg(target_os = "macos")]
fn build_nav_items<R: Runtime>(
    app: &AppHandle<R>,
    nav: &[NavMenuEntry],
) -> tauri::Result<Vec<tauri::menu::MenuItem<R>>> {
    nav.iter()
        .map(|n| {
            if n.accelerator.is_empty() {
                return MenuItemBuilder::with_id(&n.id, &n.label).build(app);
            }
            match MenuItemBuilder::with_id(&n.id, &n.label)
                .accelerator(&n.accelerator)
                .build(app)
            {
                Ok(item) => Ok(item),
                Err(e) => {
                    log::warn!(
                        target: "menu",
                        "menu: nav accelerator {:?} for {} failed ({e}); building without accelerator",
                        n.accelerator, n.id
                    );
                    MenuItemBuilder::with_id(&n.id, &n.label).build(app)
                }
            }
        })
        .collect()
}

/// The View menu's items above its Panels submenu, in order.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const VIEW_ITEM_IDS: &[&str] = &[
    "viewer.toggle-terminal",
    "viewer.toggle-right-pane",
    "viewer.toggle-inbox-rollup",
    "viewer.toggle-file-area",
    "viewer.send-to-workspace",
    "viewer.new-note",
    "viewer.focus-landmark-next",
    "viewer.focus-landmark-prev",
    "viewer.toggle-pane-full-screen",
    "viewer.toggle-console",
    "viewer.open-story-dashboard",
    "viewer.show-agents-dock",
];

/// The File menu's items, in order: the tiles' Send to Workspace….
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const FILE_ITEM_IDS: &[&str] = &["viewer.send-to-workspace"];

/// The items only the tiles have: Chat, the file area's toggle and Send, and F6's regions. Left out
/// with tiles off, where the Inbox has its own Panels item and there is no area and no region to
/// move between.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const TILES_ONLY_ITEM_IDS: &[&str] = &[
    "viewer.toggle-inbox-rollup",
    "viewer.toggle-file-area",
    "viewer.send-to-workspace",
    "viewer.new-note",
    "viewer.focus-landmark-next",
    "viewer.focus-landmark-prev",
];

/// Whether the View menu lists Toggle Pane Full Screen: not with tiles on, which have no right
/// pane to maximise. Tiles are fixed for the session, so the startup menu leaves it out before
/// the frontend's first rebuild.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn pane_full_screen_listed(tiles: bool) -> bool {
    !tiles
}

/// The View items a build draws: every one but those the frontend says are gone for this
/// session (`hidden`) and, with tiles on, the pane full screen, so a gone action has no item
/// rather than a dead one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn visible_menu_ids(hidden: &[String], tiles: bool) -> Vec<&'static str> {
    VIEW_ITEM_IDS
        .iter()
        .copied()
        .filter(|id| !hidden.iter().any(|h| h == id))
        .filter(|id| *id != "viewer.toggle-pane-full-screen" || pane_full_screen_listed(tiles))
        .filter(|id| tiles || !TILES_ONLY_ITEM_IDS.contains(id))
        .collect()
}

/// The File items a build draws: Send to Workspace… with tiles on, unless the frontend says it is
/// gone; none (and so no File menu) with them off.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn visible_file_ids(hidden: &[String], tiles: bool) -> Vec<&'static str> {
    FILE_ITEM_IDS
        .iter()
        .copied()
        .filter(|id| tiles && !hidden.iter().any(|h| h == id))
        .collect()
}

/// The View items `app`'s menu draws, with the session's tiles flag (off when none is managed).
#[cfg(target_os = "macos")]
fn view_item_ids<R: Runtime>(app: &AppHandle<R>, hidden: &[String]) -> Vec<&'static str> {
    let tiles =
        tauri::Manager::try_state::<crate::flags::TilesFlag>(app).is_some_and(|flag| flag.is_on());
    visible_menu_ids(hidden, tiles)
}

/// The File items `app`'s menu draws, with the session's tiles flag as for the View items.
#[cfg(target_os = "macos")]
fn file_item_ids<R: Runtime>(app: &AppHandle<R>, hidden: &[String]) -> Vec<&'static str> {
    let tiles =
        tauri::Manager::try_state::<crate::flags::TilesFlag>(app).is_some_and(|flag| flag.is_on());
    visible_file_ids(hidden, tiles)
}

/// Build the full menu tree from `MENU_ITEMS` + the user's overrides and
/// pushed labels + the registry-driven panel and nav lists. Used by both the
/// startup builder (empty overrides and labels + no panels/nav) and the
/// `rebuild_menu` command.
#[cfg(target_os = "macos")]
fn build_menu_internal<R: Runtime>(
    app: &AppHandle<R>,
    overrides: &HashMap<String, String>,
    labels: &HashMap<String, String>,
    panels: &[PanelMenuEntry],
    nav: &[NavMenuEntry],
    hidden: &[String],
) -> tauri::Result<Menu<R>> {
    let items = ItemSettings { overrides, labels };
    // CodeSense submenu: About, (sep), Settings…, (sep), Services,
    // (sep), Hide/HideOthers/ShowAll, (sep), Quit. Matches macOS HIG.
    let settings_item = build_item(app, "settings.open", items)?;
    let app_sub = SubmenuBuilder::new(app, "CodeSense")
        .about(None)
        .separator()
        .item(&settings_item)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    // Standard macOS Edit menu. Tauri's predefined roles wire each item
    // to the responder-chain action (`undo:`, `copy:`, `paste:`, etc.)
    // so the OS forwards the matching keystroke to whichever view has
    // first-responder status — typically the webview. Without this
    // submenu the webview never receives `copy:` / `paste:` and Cmd+C /
    // Cmd+V silently no-op.
    //
    // `select_all()` is included so Cmd+A reaches input elements (search
    // fields, text inputs) via the responder chain. Without it, macOS
    // swallows the keystroke before the webview sees it. When focus is
    // inside an <input>, the browser scopes Select All to that input's
    // text — it does not select the whole document.
    let edit_sub = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    // The File menu, the tiles' alone: it holds the items they add.
    let file_ids = file_item_ids(app, hidden);
    let file_sub = if file_ids.is_empty() {
        None
    } else {
        let mut file_builder = SubmenuBuilder::new(app, "File");
        for id in file_ids {
            file_builder = file_builder.item(&build_item(app, id, items)?);
        }
        Some(file_builder.build()?)
    };
    // The View items, less those gone for this session.
    let mut view_builder = SubmenuBuilder::new(app, "View");
    for id in view_item_ids(app, hidden) {
        view_builder = view_builder.item(&build_item(app, id, items)?);
    }
    // SW-RP-1: append the registry-driven Panels submenu (close/re-open panels)
    // when the frontend has supplied panels. Built wholesale on each rebuild.
    let panels_sub = if panels.is_empty() {
        None
    } else {
        Some(build_panels_submenu(app, panels)?)
    };
    if let Some(ref sub) = panels_sub {
        view_builder = view_builder.separator().item(sub);
    }
    let view_sub = view_builder
        .separator()
        .item(&build_item(app, "window.show-main", items)?)
        .build()?;

    // Go submenu: the registry-driven nav representatives (pushed from the
    // frontend) grouped above the org switcher. The switcher stays
    // hardcoded in MENU_ITEMS so it renders at first menu build, before the
    // frontend's first post-rehydrate push; the nav group appears once that
    // push arrives (empty at startup — no leading separator then).
    let nav_items = build_nav_items(app, nav)?;
    let mut go_builder = SubmenuBuilder::new(app, "Go");
    for item in &nav_items {
        go_builder = go_builder.item(item);
    }
    if !nav_items.is_empty() {
        go_builder = go_builder.separator();
    }
    let go_sub = go_builder
        .item(&build_item(app, "nav.switch-org", items)?)
        .build()?;

    // Window submenu, after Go: its own items, and the open windows macOS lists once
    // `install_menu` makes it the app's windows menu.
    let mut window_builder = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window");
    for item in WINDOW_MENU_ITEMS {
        window_builder = match item {
            WindowMenuItem::Minimize => window_builder.minimize_with_text(item.menu_text()),
            WindowMenuItem::Zoom => window_builder.maximize_with_text(item.menu_text()),
            WindowMenuItem::BringAllToFront => window_builder
                .separator()
                .bring_all_to_front_with_text(item.menu_text()),
        };
    }
    let window_sub = window_builder.build()?;

    // Help submenu, last, per macOS convention.
    let help_sub = SubmenuBuilder::new(app, "Help")
        .item(&build_item(app, "help.docs", items)?)
        .build()?;

    let mut menu_builder = MenuBuilder::new(app).item(&app_sub);
    if let Some(ref sub) = file_sub {
        menu_builder = menu_builder.item(sub);
    }
    menu_builder
        .item(&edit_sub)
        .item(&view_sub)
        .item(&go_sub)
        .item(&window_sub)
        .item(&help_sub)
        .build()
}

/// Sets `menu` as the app's menu, then its `Window` submenu as the app's windows menu, so
/// macOS lists, focuses and cycles (⌘`) the open windows there. Every menu goes in through
/// here: a rebuilt menu is a new `Window` submenu that must be named again.
#[cfg(target_os = "macos")]
pub fn install_menu<R: Runtime>(app: &AppHandle<R>, menu: Menu<R>) -> tauri::Result<()> {
    let window_sub = Menu::get(&menu, WINDOW_SUBMENU_ID);
    AppHandle::set_menu(app, menu)?;
    match window_sub {
        Some(MenuItemKind::Submenu(sub)) => {
            tauri::menu::Submenu::set_as_windows_menu_for_nsapp(&sub)
        }
        _ => {
            log::warn!(target: "menu", "menu: no Window submenu to install");
            Ok(())
        }
    }
}

/// Startup menu builder. No disk reads, no user overrides — just the
/// defaults from MENU_ITEMS. The frontend calls `rebuild_menu` once
/// after the shortcuts store rehydrates, so any live overrides appear
/// within the first render cycle after startup.
#[cfg(target_os = "macos")]
pub fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    build_menu_internal(app, &HashMap::new(), &HashMap::new(), &[], &[], &[])
}

/// Installs the startup menu ([`build_menu`] through [`install_menu`]), from `.setup()`.
/// Windows/Linux: no-op (macOS-only menu).
#[allow(unused_variables)]
pub fn install_startup_menu<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    {
        if let Err(e) = build_menu(app).and_then(|menu| install_menu(app, menu)) {
            log::warn!(target: "menu", "menu: startup menu not installed: {e}");
        }
    }
}

/// Menu event forwarder. Pure dispatch — sends `menu:action` with the
/// item id as payload to the one window `windows::focus::menu_target` picks.
/// Business logic lives on the frontend side (`SHORTCUT_ACTIONS[].run()`).
#[cfg(target_os = "macos")]
pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id = event.id().0.clone();
    // SV-8: the menu-bar item's entries are its own to handle.
    if id.starts_with(crate::commands::terminal_server_tray::MENU_ID_PREFIX) {
        return;
    }
    log::info!(target: "menu", "menu item clicked: {id}");
    crate::windows::focus::emit_menu_action(
        app,
        &*tauri::Manager::state::<crate::windows::focus::FocusTracker>(app),
        &tauri::Manager::state::<crate::windows::registry::WindowRegistry>(app),
        id,
    );
}

/// Rebuild the macOS menu with the user's current shortcut overrides and the
/// labels the frontend pushes. Called by the frontend after the shortcuts
/// store rehydrates, once the tiles flag is read, and on every successful
/// `setShortcut` / `resetShortcut` / `resetAll`. `hidden` names the View items gone for this
/// session (the right bar's toggles under the right slot); they are left out, not disabled.
///
/// Windows/Linux: no-op (macOS-only menu).
#[tauri::command]
#[allow(unused_variables)]
pub async fn rebuild_menu<R: Runtime>(
    app: AppHandle<R>,
    overrides: HashMap<String, String>,
    panels: Vec<PanelMenuEntry>,
    nav: Vec<NavMenuEntry>,
    labels: Option<HashMap<String, String>>,
    hidden: Option<Vec<String>>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let labels = labels.unwrap_or_default();
        let hidden = hidden.unwrap_or_default();
        let menu = build_menu_internal(&app, &overrides, &labels, &panels, &nav, &hidden)
            .map_err(|e| format!("{e}"))?;
        install_menu(&app, menu).map_err(|e| format!("{e}"))?;
        log::info!(
            target: "menu",
            "rebuild_menu: applied with {} override(s), {} panel(s), {} nav item(s)",
            overrides.len(),
            panels.len(),
            nav.len()
        );
    }
    Ok(())
}

#[cfg(test)]
mod items {
    use super::*;

    // MENU_ITEMS holds ONLY the statically-built items (app/view toggles + the
    // Go org switcher and Help docs). The curated nav commands are pushed dynamically as
    // `NavMenuEntry`s and are intentionally NOT here — the frontend
    // `buildNavMenuEntries` test pins that set.
    #[test]
    fn menu_items_cover_the_expected_set() {
        let ids: Vec<&str> = MENU_ITEMS.iter().map(|(id, _, _)| *id).collect();
        assert_eq!(
            ids,
            vec![
                "settings.open",
                "viewer.toggle-terminal",
                "viewer.toggle-right-pane",
                "viewer.toggle-inbox-rollup",
                "viewer.toggle-file-area",
                "viewer.send-to-workspace",
                "viewer.new-note",
                "viewer.focus-landmark-next",
                "viewer.focus-landmark-prev",
                "viewer.toggle-pane-full-screen",
                "viewer.toggle-console",
                "viewer.open-story-dashboard",
                "viewer.show-agents-dock",
                "nav.switch-org",
                "window.show-main",
                "help.docs",
            ],
        );
    }

    #[test]
    fn visible_menu_ids_draws_every_view_item_with_none_hidden() {
        assert_eq!(
            visible_menu_ids(&[], false),
            vec![
                "viewer.toggle-terminal",
                "viewer.toggle-right-pane",
                "viewer.toggle-pane-full-screen",
                "viewer.toggle-console",
                "viewer.open-story-dashboard",
                "viewer.show-agents-dock",
            ],
        );
    }

    #[test]
    fn visible_menu_ids_adds_the_file_area_items_beside_the_slot_toggles_with_tiles_on() {
        assert_eq!(
            visible_menu_ids(&[], true),
            vec![
                "viewer.toggle-terminal",
                "viewer.toggle-right-pane",
                "viewer.toggle-inbox-rollup",
                "viewer.toggle-file-area",
                "viewer.send-to-workspace",
                "viewer.new-note",
                "viewer.focus-landmark-next",
                "viewer.focus-landmark-prev",
                "viewer.toggle-console",
                "viewer.open-story-dashboard",
                "viewer.show-agents-dock",
            ],
        );
    }

    #[test]
    fn the_file_menu_holds_send_to_workspace_with_tiles_on_and_nothing_with_them_off() {
        assert_eq!(
            visible_file_ids(&[], true),
            vec!["viewer.send-to-workspace"]
        );
        assert!(visible_file_ids(&[], false).is_empty());
        let hidden = ["viewer.send-to-workspace".to_string()];
        assert!(visible_file_ids(&hidden, true).is_empty());
    }

    #[test]
    fn visible_menu_ids_omits_the_hidden_items_and_ignores_unknown_ids() {
        let hidden = [
            "viewer.toggle-right-pane".to_string(),
            "viewer.toggle-pane-full-screen".to_string(),
            "no.such-item".to_string(),
        ];
        assert_eq!(
            visible_menu_ids(&hidden, false),
            vec![
                "viewer.toggle-terminal",
                "viewer.toggle-console",
                "viewer.open-story-dashboard",
                "viewer.show-agents-dock",
            ],
        );
    }

    #[test]
    fn pane_full_screen_is_listed_only_with_tiles_off() {
        assert!(pane_full_screen_listed(false));
        assert!(!pane_full_screen_listed(true));
    }

    #[test]
    fn visible_menu_ids_leaves_out_the_pane_full_screen_with_tiles_on() {
        assert!(!visible_menu_ids(&[], true).contains(&"viewer.toggle-pane-full-screen"));
    }

    #[test]
    fn window_menu_items_are_minimize_zoom_and_bring_all_to_front() {
        let labels: Vec<&str> = WINDOW_MENU_ITEMS.iter().map(|i| i.menu_text()).collect();
        assert_eq!(labels, vec!["Minimize", "Zoom", "Bring All to Front"]);
    }

    #[test]
    fn window_menu_items_are_not_registry_actions() {
        for item in WINDOW_MENU_ITEMS {
            assert!(
                !MENU_ITEMS
                    .iter()
                    .any(|(_, label, _)| *label == item.menu_text()),
                "{item:?} is a predefined item, not a menu:action row"
            );
        }
    }

    #[test]
    fn a_pushed_label_names_the_item_and_a_blank_or_missing_one_keeps_the_default() {
        use std::collections::HashMap;
        let default = "Toggle Right Pane";
        let pushed = HashMap::from([(
            "viewer.toggle-right-pane".to_string(),
            "Last-Used Pin's Overlay".to_string(),
        )]);
        assert_eq!(
            item_label("viewer.toggle-right-pane", default, &pushed),
            "Last-Used Pin's Overlay"
        );
        assert_eq!(
            item_label("viewer.toggle-right-pane", default, &HashMap::new()),
            default
        );
        let blank = HashMap::from([("viewer.toggle-right-pane".to_string(), " ".to_string())]);
        assert_eq!(
            item_label("viewer.toggle-right-pane", default, &blank),
            default
        );
        assert_eq!(
            item_label("viewer.toggle-terminal", "Toggle Terminal", &pushed),
            "Toggle Terminal"
        );
    }

    #[test]
    fn show_main_window_has_a_row_with_no_accelerator() {
        assert!(MENU_ITEMS.contains(&("window.show-main", "Show Main Window", "")));
    }

    #[test]
    fn help_docs_has_a_row_with_no_accelerator() {
        assert!(MENU_ITEMS.contains(&("help.docs", "CodeSense Help", "")));
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    // Pins the frontend↔Rust contract for the pushed Go nav section: the
    // `{ id, label, accelerator }` shape `rebuild_menu` receives. A drift on
    // either side (renamed/removed field) fails here.
    #[test]
    fn nav_menu_entry_deserializes_from_the_pushed_shape() {
        let entry: NavMenuEntry = serde_json::from_value(serde_json::json!({
            "id": "viewer.cycle-workspace-next",
            "label": "Cycle Story Workspace Next",
            "accelerator": "CmdOrCtrl+Alt+]",
        }))
        .expect("nav entry deserializes");
        assert_eq!(entry.id, "viewer.cycle-workspace-next");
        assert_eq!(entry.label, "Cycle Story Workspace Next");
        assert_eq!(entry.accelerator, "CmdOrCtrl+Alt+]");
    }

    #[test]
    fn menu_item_ids_are_unique() {
        let mut seen = std::collections::HashSet::new();
        for (id, _, _) in MENU_ITEMS {
            assert!(seen.insert(*id), "duplicate id: {id}");
        }
    }

    /// The View items an app's menu draws, with its tiles flag managed `on` (or none managed).
    fn view_items_with(tiles: Option<bool>) -> Vec<&'static str> {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        if let Some(on) = tiles {
            tauri::Manager::manage(&app, crate::flags::TilesFlag::fixed(on));
        }
        view_item_ids(app.handle(), &[])
    }

    #[test]
    fn the_view_menu_leaves_out_the_pane_full_screen_with_tiles_on() {
        assert!(!view_items_with(Some(true)).contains(&"viewer.toggle-pane-full-screen"));
        assert!(view_items_with(Some(true)).contains(&"viewer.toggle-console"));
    }

    #[test]
    fn the_view_menu_lists_the_pane_full_screen_with_tiles_off_or_unread() {
        assert!(view_items_with(Some(false)).contains(&"viewer.toggle-pane-full-screen"));
        assert!(view_items_with(None).contains(&"viewer.toggle-pane-full-screen"));
    }

    #[test]
    fn pane_full_screen_has_no_default_accelerator() {
        assert!(MENU_ITEMS.contains(&(
            "viewer.toggle-pane-full-screen",
            "Toggle Pane Full Screen",
            "",
        )));
    }

    #[test]
    fn every_bound_default_accelerator_uses_cmd_or_ctrl() {
        for (id, _, accel) in MENU_ITEMS {
            // F6 and ⇧F6 move focus between regions: function keys take no modifier of their own.
            let function_key = accel.trim_start_matches("Shift+").starts_with('F');
            assert!(
                accel.is_empty() || accel.starts_with("CmdOrCtrl") || function_key,
                "{id}: accelerator {accel:?} should start with CmdOrCtrl",
            );
        }
    }

    #[test]
    fn settings_label_uses_macos_ellipsis() {
        let (_, label, _) = MENU_ITEMS
            .iter()
            .find(|(id, _, _)| *id == "settings.open")
            .expect("settings.open exists");
        assert!(
            label.ends_with('…'),
            "settings label should end with a single-character ellipsis per macOS HIG, got {label:?}"
        );
    }
}
