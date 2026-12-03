// SPDX-License-Identifier: MIT
//! `windows.json`: the satellites' window-level state, one section per local profile, and the
//! one module that writes it.
//!
//! - **Shape.** `{schemaVersion, journalSeq, profiles: {<principal>: {windows: [{label, kind,
//!   layoutRef, items, bounds, ...}], returning: [{seq, key}], ...}}, ...}`. Satellite entries
//!   only; `main`'s items live in `app-state.json`. `layoutRef` is copied as the registry holds
//!   it and never read: this module never opens a Layout file.
//! - **One writer.** Every write goes through [`PersistSink`], held by the registry, under the
//!   registry's lock: the current file is copied to `windows.json.bak` (only when it parsed),
//!   then the new file is written, each through `write_tmp_plain_fsync_rename`. Boot sweeps
//!   leftover `windows.json.tmp.*` first.
//! - **Tolerant reads.** A section, window entry, `returning` entry or item key that does not
//!   parse is kept as raw JSON and written back unchanged; unknown fields ride along in
//!   `extras`; a newer `schemaVersion` is kept. Only a file that is not a JSON object with a
//!   `schemaVersion` is corrupt, and then `.bak` is read instead. A newer file this build
//!   can't parse, or a read of the file or `.bak` that fails with an I/O error (anything but
//!   not-found), is left as it is: nothing is written by that boot, and a later write, which
//!   reads the file again, fails while that read does.
//! - **Boot.** The active profile's satellite items move under its `returning` in one write
//!   (each entry stays, emptied); `window_main_state_applied` re-sends `returning` to `main`
//!   with its seqs through `returns::resend_locked`, on every call. Other profiles' sections are left as
//!   they are, and a section whose profile is gone is dropped with a notice.
//! - **Journal.** A move writes the section before ownership changes ([`move_write`]); a
//!   return puts its keys under `returning`, each with the next seq ([`journal_return`]), and
//!   every `window:items-returned` carries those seqs. An entry stays until `main` has saved
//!   its item in `app-state.json` and confirms the seq ([`confirm_main_flush`]), so an item
//!   not yet saved there is re-sent at the next launch, never lost.
//! - **Quit.** [`quit_freeze`] freezes membership and aborts every move, [`quit_flush_step`]
//!   asks every window to flush under one 500 ms cap, and [`quit_write`] writes the satellites
//!   from the registry in the drain's last hook.
//!
//! Calls on this file's types and the sink are written as paths (`PersistSink::principal(..)`)
//! so `explicit_sync_unattended_writer_guard`'s call graph resolves them.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(test)]
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::Instant;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::domain::Principal;

use super::item_key::ItemKey;
use super::label::{is_satellite_label, MAIN_LABEL};
use super::lifecycle::{self, LifecycleHost};
use super::moves::{self, MoveHost, MoveTimer};
use super::pending_timeout::PENDING_TIMEOUT_MS;
use super::placement::{self, Anchor, Classified, CoordSpace, MonitorInfo, Placement, WindowState};
use super::registry::{Frozen, Locked, SatelliteRecord, Seed, WindowHost, WindowRegistry};
use super::returns::{self, ReturnReason};

/// The schema this build writes. A newer file keeps its own.
pub const SCHEMA_VERSION: u64 = 1;

const WINDOWS_FILE: &str = "windows.json";
const WINDOWS_BAK: &str = "windows.json.bak";
/// The tmp names `write_tmp_plain_fsync_rename` stages the file and `.bak` under.
const WINDOWS_TMP_PREFIXES: [&str; 2] = ["windows.json.tmp.", "windows.json.bak.tmp."];
const SATELLITE_KIND: &str = "satellite";

/// To each window at quit: flush, then answer through `window_quit_flush_ack`.
pub const QUIT_FLUSH_EVENT: &str = "app:quit-flush";

/// Where a write may be cut short, for the kill-point tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KillPoint {
    BeforeBak,
    AfterBak,
    BeforeMain,
    AfterRename,
}

/// The data dir, the principal and the disk, as every `windows.json` write sees them.
pub trait PersistSink: Send + Sync {
    /// The app data dir, beside `app-state.json`; `None` persists nothing.
    fn state_dir(&self) -> Option<PathBuf>;
    /// The active local profile, read under the registry's lock.
    fn principal(&self) -> Option<Principal>;
    /// Writes `bytes` to `dest` atomically (tmp, fsync, rename).
    fn write(&self, dest: &Path, bytes: &[u8]) -> io::Result<()>;
    /// Called around each `.bak` and main write.
    fn kill_point(&self, _point: KillPoint) {}
    /// Every local profile's principal, or `None` when the list could not be read: a section
    /// is dropped only on a list that was read and lacks it.
    fn known_principals(&self) -> Option<Vec<Principal>> {
        None
    }
    /// The org slugs of the active profile's registered context repos (any availability), or
    /// `None` when they could not be read: boot then drops no entry for its repo.
    fn attached_repos(&self) -> Option<BTreeSet<String>> {
        None
    }
}

/// A sink with no data dir: nothing is read or written.
#[cfg(test)]
pub struct NoPersist;

#[cfg(test)]
impl PersistSink for NoPersist {
    fn state_dir(&self) -> Option<PathBuf> {
        None
    }

    fn principal(&self) -> Option<Principal> {
        None
    }

    fn write(&self, _: &Path, _: &[u8]) -> io::Result<()> {
        Ok(())
    }
}

/// The app's sink, bound to the app handle in setup before the boot read.
#[derive(Default)]
pub struct AppSink {
    app: OnceLock<tauri::AppHandle>,
}

impl AppSink {
    pub fn attach_app(&self, app: tauri::AppHandle) {
        if OnceLock::set(&self.app, app).is_err() {
            log::warn!(target: "windows", "persist sink bound twice");
        }
    }
}

impl PersistSink for AppSink {
    fn state_dir(&self) -> Option<PathBuf> {
        let app = OnceLock::get(&self.app)?;
        let file = Result::ok(crate::commands::system::app_state_file(app))?;
        Path::parent(&file).map(Path::to_path_buf)
    }

    fn principal(&self) -> Option<Principal> {
        let app = OnceLock::get(&self.app)?;
        crate::commands::local_profile::peek_active(app).map(|profile| profile.principal)
    }

    fn write(&self, dest: &Path, bytes: &[u8]) -> io::Result<()> {
        crate::content_engine::atomic_io::write_tmp_plain_fsync_rename(dest, bytes).map_err(|e| {
            match e {
                crate::content_engine::Error::Io(e) => e,
                other => io::Error::other(other.to_string()),
            }
        })
    }

    fn known_principals(&self) -> Option<Vec<Principal>> {
        use tauri::Manager;
        let app = OnceLock::get(&self.app)?;
        let state = app.try_state::<crate::commands::local_profile::LocalProfileState>()?;
        crate::commands::local_profile::LocalProfileState::known_principals(&state)
    }

    fn attached_repos(&self) -> Option<BTreeSet<String>> {
        let home = crate::commands::paths::codesense_home_dir()?;
        let principal = PersistSink::principal(self)?;
        let summaries = crate::commands::org::discover_local_orgs_impl(&home, &principal);
        Result::ok(summaries).map(|rows| Iterator::collect(rows.into_iter().map(|r| r.slug)))
    }
}

// ── Shell windows ────────────────────────────────────────────────────────────────────────

/// The `extras` key of a window that renders a workspace or group, and of its context repo.
/// They ride in `extras` so an older build keeps them as written.
const SHELL_KEY: &str = "shell";
const REPO_KEY: &str = "repo";

/// Whether a saved window renders a workspace or group: `false` when the file predates it.
pub fn saved_shell(window: &PersistedWindow) -> bool {
    Option::and_then(window.extras.get(SHELL_KEY), Value::as_bool).unwrap_or(false)
}

/// A saved window's context repo: `None` when the file predates it.
pub fn saved_repo(window: &PersistedWindow) -> Option<String> {
    Option::and_then(window.extras.get(REPO_KEY), Value::as_str).map(str::to_owned)
}

/// Merges `shell` and `repo` into `extras`, every other key kept. A one-item window writes
/// neither, as before this build.
fn stamp_shell(extras: &mut Map<String, Value>, shell: bool, repo: Option<&str>) {
    if shell {
        Map::insert(extras, SHELL_KEY.to_owned(), Value::Bool(true));
    } else {
        Map::remove(extras, SHELL_KEY);
    }
    match repo {
        Some(repo) => {
            Map::insert(extras, REPO_KEY.to_owned(), Value::String(repo.to_owned()));
        }
        None => {
            Map::remove(extras, REPO_KEY);
        }
    }
}

/// `set_layout`'s write, at once, under the held lock: `label`'s entry takes its Layout,
/// `shell` and `repo` (made, with no items, when there is none). With no active profile nothing
/// is written. A failed write leaves the registry as it is; the next writer saves it.
pub fn layout_write(locked: &mut Locked<'_>, label: &str) -> io::Result<bool> {
    let Some(principal) = active_principal(locked) else {
        return Ok(false);
    };
    let Some(record) =
        Iterator::find(&mut Locked::satellite_records(locked).into_iter(), |s| s.label == label)
    else {
        return Ok(false);
    };
    write_section(locked, &principal, |section| {
        let at = section.windows.iter_mut().find_map(|w| match w {
            Slot::Read(w) if w.label == label => Some(w),
            _ => None,
        });
        let window = match at {
            Some(window) => window,
            None => {
                Vec::push(
                    &mut section.windows,
                    Slot::Read(PersistedWindow {
                        label: label.to_owned(),
                        kind: SATELLITE_KIND.to_owned(),
                        layout_ref: None,
                        items: Vec::new(),
                        bounds: Value::Null,
                        placement: None,
                        extras: Map::new(),
                    }),
                );
                let Some(Slot::Read(window)) = section.windows.last_mut() else {
                    return false;
                };
                window
            }
        };
        let before = window.clone();
        window.layout_ref = record.layout_ref.clone();
        stamp_shell(&mut window.extras, record.shell, record.repo.as_deref());
        *window != before
    })
}

/// `set_repo`'s write, at once, under the held lock: each of `labels`' entries takes its `shell`
/// and `repo`. No entry is made: a satellite with none holds no item and no Layout, so a restore
/// has nothing to bring back. With no active profile nothing is written. A failed write leaves
/// the registry as it is; the next writer saves it.
pub fn repo_write(locked: &mut Locked<'_>, labels: &[String]) -> io::Result<bool> {
    let Some(principal) = active_principal(locked) else {
        return Ok(false);
    };
    let records: Vec<SatelliteRecord> = Iterator::collect(Iterator::filter(
        Vec::into_iter(Locked::satellite_records(locked)),
        |s| <[String]>::contains(labels, &s.label),
    ));
    if Vec::is_empty(&records) {
        return Ok(false);
    }
    write_section(locked, &principal, |section| {
        let mut changed = false;
        for window in &mut section.windows {
            let Slot::Read(window) = window else {
                continue;
            };
            let mine = |s: &&SatelliteRecord| s.label == window.label;
            let Some(record) = Iterator::find(&mut <[SatelliteRecord]>::iter(&records), mine) else {
                continue;
            };
            let before = Map::clone(&window.extras);
            stamp_shell(&mut window.extras, record.shell, Option::as_deref(&record.repo));
            changed |= window.extras != before;
        }
        changed
    })
}

// ── The file ─────────────────────────────────────────────────────────────────────────────

/// A value that parsed as `T`, or the raw JSON it was, kept and written back unchanged.
#[derive(Debug, Clone, PartialEq)]
pub enum Slot<T> {
    Read(T),
    Raw(Value),
}

impl<'de, T: DeserializeOwned> Deserialize<'de> for Slot<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let raw = Value::deserialize(d)?;
        Ok(match serde_json::from_value::<T>(Value::clone(&raw)) {
            Ok(read) => Slot::Read(read),
            Err(_) => Slot::Raw(raw),
        })
    }
}

impl<T: Serialize> Serialize for Slot<T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Slot::Read(read) => T::serialize(read, s),
            Slot::Raw(raw) => Value::serialize(raw, s),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsFile {
    pub schema_version: u64,
    #[serde(default)]
    pub journal_seq: u64,
    #[serde(default)]
    pub profiles: BTreeMap<String, Slot<ProfileSection>>,
    /// `main`'s saved place, outside every section: `main` is no profile's. One that does not
    /// parse reads as none (`placement_of`) and is kept as written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_placement: Option<Slot<Placement>>,
    #[serde(flatten)]
    pub extras: Map<String, Value>,
}

/// One local profile's satellites and its `returning` journal.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSection {
    #[serde(default)]
    pub windows: Vec<Slot<PersistedWindow>>,
    #[serde(default)]
    pub returning: Vec<Slot<ReturningEntry>>,
    #[serde(flatten)]
    pub extras: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWindow {
    pub label: String,
    /// `satellite`, or a newer build's kind, kept as written ([`window_kind`]).
    pub kind: String,
    #[serde(default)]
    pub layout_ref: Option<String>,
    pub items: Vec<Slot<ItemKey>>,
    /// `null`: kept as written, never read; the window's place is `placement`.
    #[serde(default)]
    pub bounds: Value,
    /// The window's saved place. Missing or unreadable reads as none (`placement_of`); an
    /// unreadable one is kept as written until a new place replaces it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<Slot<Placement>>,
    #[serde(flatten)]
    pub extras: Map<String, Value>,
}

/// An item handed back to `main` and not yet confirmed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReturningEntry {
    pub seq: u64,
    pub key: ItemKey,
    #[serde(flatten)]
    pub extras: Map<String, Value>,
}

/// A window entry's kind as this build reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PersistedKind {
    Satellite,
    #[serde(other)]
    Unknown,
}

pub fn window_kind(window: &PersistedWindow) -> PersistedKind {
    serde_json::from_value(Value::String(window.kind.clone())).unwrap_or(PersistedKind::Unknown)
}

fn empty_file() -> WindowsFile {
    WindowsFile {
        schema_version: SCHEMA_VERSION,
        journal_seq: 0,
        profiles: BTreeMap::new(),
        main_placement: None,
        extras: Map::new(),
    }
}

/// A saved placement as this build reads it. One that does not parse (a missing `monitorKey`
/// or `maximized` included) reads as none, so its entry keeps its items and is placed as a
/// window with no saved place.
fn placement_of(slot: &Option<Slot<Placement>>) -> Option<Placement> {
    match slot {
        Some(Slot::Read(placement)) => Some(placement.clone()),
        _ => None,
    }
}

/// Every window's placement, as the registry holds them: what each write carries.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Placements {
    pub main: Option<Placement>,
    pub windows: BTreeMap<String, Placement>,
}

/// Sets each entry's placement from `placements`. Returns whether one changed.
fn stamp_section(section: &mut ProfileSection, placements: &Placements) -> bool {
    let mut changed = false;
    for slot in &mut section.windows {
        let Slot::Read(window) = slot else {
            continue;
        };
        let Some(placement) = BTreeMap::get(&placements.windows, &window.label) else {
            continue;
        };
        if Option::as_ref(&placement_of(&window.placement)) != Some(placement) {
            window.placement = Some(Slot::Read(placement.clone()));
            changed = true;
        }
    }
    changed
}

/// Sets `mainPlacement` when the registry holds one. Returns whether it changed.
fn stamp_main(file: &mut WindowsFile, placements: &Placements) -> bool {
    match &placements.main {
        Some(main) if Option::as_ref(&placement_of(&file.main_placement)) != Some(main) => {
            file.main_placement = Some(Slot::Read(main.clone()));
            true
        }
        _ => false,
    }
}

fn parse(bytes: &[u8]) -> Result<WindowsFile, serde_json::Error> {
    serde_json::from_slice::<WindowsFile>(bytes)
}

/// Where a read came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadSource {
    Main,
    Missing,
    /// `windows.json` did not parse and `.bak` was read.
    Bak,
    /// Neither file parsed: the file reads as empty.
    Unrecoverable,
    /// A newer build's file that this build can't parse: it reads as empty and is never
    /// written over, so the newer build finds it as it left it.
    Newer,
    /// Reading `windows.json`, or the `.bak` behind it, failed with an I/O error other than
    /// not-found: that is not corruption, so the file reads as empty and both are left alone.
    ReadError,
}

/// Whether `bytes` that did not parse are a newer build's file: JSON whose `schemaVersion` is
/// there but is not a version this build knows. Such a file is never `.bak`-recovered.
fn is_newer(bytes: &[u8]) -> bool {
    let Ok(Value::Object(top)) = serde_json::from_slice::<Value>(bytes) else {
        return false;
    };
    match Map::get(&top, "schemaVersion") {
        None => false,
        Some(version) => !Option::is_some_and(Value::as_u64(version), |v| v <= SCHEMA_VERSION),
    }
}

/// Reads `dir`'s `windows.json`, or its `.bak` when the file does not parse or is missing
/// beside it. A newer build's file and an I/O error on either file read as empty ([`ReadSource::Newer`],
/// [`ReadSource::ReadError`]). A leftover tmp is never read. Two windows naming one
/// `layoutRef` in a section: the first by label keeps it.
fn read_windows_file(dir: &Path) -> (WindowsFile, ReadSource) {
    let (mut file, source) = match std::fs::read(Path::join(dir, WINDOWS_FILE)) {
        // A `.bak` without its main file means the main file was lost, not never written.
        Err(e) if std::io::Error::kind(&e) == io::ErrorKind::NotFound => {
            if Path::exists(&Path::join(dir, WINDOWS_BAK)) {
                log::warn!(target: "windows", "{WINDOWS_FILE} is missing beside its backup");
                read_bak(dir)
            } else {
                (empty_file(), ReadSource::Missing)
            }
        }
        Err(e) => {
            log::warn!(target: "windows", "{WINDOWS_FILE} unreadable, left as it is: {e}");
            (empty_file(), ReadSource::ReadError)
        }
        Ok(bytes) => match parse(&bytes) {
            Ok(file) => (file, ReadSource::Main),
            Err(e) if is_newer(&bytes) => {
                log::warn!(target: "windows", "{WINDOWS_FILE} is from a newer build and does not parse here, left as it is: {e}");
                (empty_file(), ReadSource::Newer)
            }
            Err(e) => {
                log::warn!(target: "windows", "{WINDOWS_FILE} does not parse: {e}");
                read_bak(dir)
            }
        },
    };
    // The counter never falls behind a seq in the file, an unparsed entry's included, so a
    // lost or low `journalSeq` can't hand out a seq an entry already has (one confirm would
    // clear both). A seq past `MAX_SEQ` doesn't count.
    let in_range = |seq: u64| seq <= MAX_SEQ;
    let mut highest = if in_range(file.journal_seq) {
        file.journal_seq
    } else {
        0
    };
    for section in file.profiles.values_mut() {
        if let Slot::Read(section) = section {
            dedupe_layout_refs(section);
            for entry in &section.returning {
                let seq = match entry {
                    Slot::Read(entry) => Some(entry.seq),
                    Slot::Raw(raw) => Option::and_then(Value::get(raw, "seq"), Value::as_u64),
                };
                if let Some(seq) = Option::filter(seq, |seq| in_range(*seq)) {
                    highest = u64::max(highest, seq);
                }
            }
        }
    }
    // A seq past `MAX_SEQ`, or one an earlier entry of the same section has, is renumbered
    // past the highest in the file, the same way at every read until a write keeps it. With no
    // seq left, the entry is kept unparsed. Only a section's own seqs are confirmed together,
    // so a seq another profile's section also has stays, and that section is never changed.
    for section in file.profiles.values_mut() {
        if let Slot::Read(section) = section {
            let mut seen = BTreeSet::new();
            for entry in &mut section.returning {
                let Slot::Read(read) = &mut *entry else {
                    continue;
                };
                if in_range(read.seq) && BTreeSet::insert(&mut seen, read.seq) {
                    continue;
                }
                match next_seq(highest) {
                    Some(next) => {
                        highest = next;
                        read.seq = next;
                        BTreeSet::insert(&mut seen, next);
                    }
                    None => {
                        let raw = serde_json::to_value(&*read).unwrap_or(Value::Null);
                        *entry = Slot::Raw(raw);
                    }
                }
            }
        }
    }
    file.journal_seq = highest;
    (file, source)
}

fn read_bak(dir: &Path) -> (WindowsFile, ReadSource) {
    match std::fs::read(Path::join(dir, WINDOWS_BAK)) {
        Ok(bytes) => match parse(&bytes) {
            Ok(file) => (file, ReadSource::Bak),
            // A newer build's `.bak` is its one good copy: never write over the main file.
            Err(_) if is_newer(&bytes) => (empty_file(), ReadSource::Newer),
            Err(_) => (empty_file(), ReadSource::Unrecoverable),
        },
        Err(e) if std::io::Error::kind(&e) == io::ErrorKind::NotFound => {
            (empty_file(), ReadSource::Unrecoverable)
        }
        // `.bak` may be the one good copy: a failed read of it is not a lost `.bak`.
        Err(e) => {
            log::warn!(target: "windows", "{WINDOWS_BAK} unreadable, left as it is: {e}");
            (empty_file(), ReadSource::ReadError)
        }
    }
}

fn dedupe_layout_refs(section: &mut ProfileSection) {
    let mut order: Vec<&mut PersistedWindow> =
        Iterator::collect(section.windows.iter_mut().filter_map(|w| match w {
            Slot::Read(w) => Some(w),
            Slot::Raw(_) => None,
        }));
    order.sort_by(|a, b| std::cmp::Ord::cmp(&a.label, &b.label));
    let mut seen = BTreeSet::new();
    for window in order {
        if let Some(layout) = &window.layout_ref {
            if !BTreeSet::insert(&mut seen, (saved_repo(window), layout.clone())) {
                log::warn!(target: "windows", "{} shares a Layout; cleared", window.label);
                window.layout_ref = None;
            }
        }
    }
}

// ── The writer ───────────────────────────────────────────────────────────────────────────

/// Writes `file` to `dir`, copying the current file to `.bak` first when it parsed. Writes
/// nothing when the bytes would not change. Call under the registry's lock.
fn write_windows_file(sink: &dyn PersistSink, dir: &Path, file: &WindowsFile) -> io::Result<()> {
    let mut bytes = serde_json::to_vec_pretty(file).map_err(io::Error::other)?;
    Vec::push(&mut bytes, b'\n');
    let main = Path::join(dir, WINDOWS_FILE);
    let current = Result::ok(std::fs::read(&main));
    if current.as_deref() == Some(&bytes[..]) {
        return Ok(());
    }
    if let Some(current) = current.filter(|c| parse(c).is_ok()) {
        PersistSink::kill_point(sink, KillPoint::BeforeBak);
        PersistSink::write(sink, &Path::join(dir, WINDOWS_BAK), &current)?;
        PersistSink::kill_point(sink, KillPoint::AfterBak);
    }
    PersistSink::kill_point(sink, KillPoint::BeforeMain);
    PersistSink::write(sink, &main, &bytes)?;
    PersistSink::kill_point(sink, KillPoint::AfterRename);
    Ok(())
}

fn is_tmp(name: &str) -> bool {
    Iterator::any(&mut WINDOWS_TMP_PREFIXES.iter(), |prefix| {
        str::starts_with(name, prefix)
    })
}

/// Removes every leftover `windows.json.tmp.*` (and `.bak`'s) in `dir`. Boot calls it before
/// it reads.
fn sweep_tmp(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = std::fs::DirEntry::file_name(&entry);
        if is_tmp(&name.to_string_lossy()) {
            let path = std::fs::DirEntry::path(&entry);
            if let Err(e) = std::fs::remove_file(&path) {
                log::warn!(target: "windows", "leftover {} not removed: {e}", Path::display(&path));
            }
        }
    }
}

/// Reads the file, lets `f` change `principal`'s section (created when missing) and the
/// file's journal seq, and writes when `f` says it changed something. Every other section is
/// copied through. A section that does not parse is left alone and `f` is not called.
fn update_section(
    sink: &dyn PersistSink,
    principal: &Principal,
    placements: Option<&Placements>,
    f: impl FnOnce(&mut ProfileSection, &mut u64) -> bool,
) -> io::Result<bool> {
    let Some(dir) = PersistSink::state_dir(sink) else {
        return Ok(false);
    };
    let (mut file, source) = read_windows_file(&dir);
    // Only boot recovers: a write that started from `.bak` or an empty file would undo the
    // last change and drop the other profiles' sections. A newer build's file and a read
    // error refuse too, for the whole session, so a move aborts as `persist_failed` until a
    // relaunch reads the file cleanly: a newer build owns that file, and this one never writes
    // over it. No data dir is the other case: there is no file to keep, so a move commits
    // unsaved (`move_write`).
    if !matches!(source, ReadSource::Main | ReadSource::Missing) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the windows file was not read cleanly; nothing written until the next launch recovers it",
        ));
    }
    let key = Principal::as_str(principal).to_owned();
    let slot = file
        .profiles
        .entry(key)
        .or_insert_with(|| Slot::Read(<ProfileSection as Default>::default()));
    let Slot::Read(section) = slot else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the profile's section is unreadable; left as it is",
        ));
    };
    let changed = f(section, &mut file.journal_seq);
    let stamped = Option::is_some_and(placements, |p| stamp_section(section, p));
    let main_stamped = Option::is_some_and(placements, |p| stamp_main(&mut file, p));
    if !changed && !stamped && !main_stamped {
        return Ok(false);
    }
    file.schema_version = u64::max(file.schema_version, SCHEMA_VERSION);
    write_windows_file(sink, &dir, &file)?;
    Ok(true)
}

/// One section write keyed by an explicit principal, under the held lock: `f` changes the
/// section and says whether it changed it, and the file is written only when it did. Every
/// other section and the journal seq are copied through. Returns whether it wrote.
pub fn write_section(
    locked: &mut Locked<'_>,
    principal: &Principal,
    f: impl FnOnce(&mut ProfileSection) -> bool,
) -> io::Result<bool> {
    let sink = Locked::sink(locked);
    let placements = Locked::placements(locked);
    update_section(&*sink, principal, Some(&placements), |section, _| f(section))
}

// ── The journal ──────────────────────────────────────────────────────────────────────────

/// Takes `key` out of every window entry and out of `returning`. Returns whether it was in
/// either.
fn forget_key(section: &mut ProfileSection, key: &ItemKey) -> bool {
    let mut changed = false;
    for window in &mut section.windows {
        if let Slot::Read(window) = window {
            let before = window.items.len();
            Vec::retain(
                &mut window.items,
                |k| !matches!(k, Slot::Read(k) if k == key),
            );
            changed |= window.items.len() != before;
        }
    }
    let before = section.returning.len();
    Vec::retain(
        &mut section.returning,
        |r| !matches!(r, Slot::Read(r) if r.key == *key),
    );
    changed | (section.returning.len() != before)
}

/// The highest seq handed out: `main` reads a seq past it as an inexact number
/// (JavaScript's `Number.MAX_SAFE_INTEGER`).
const MAX_SEQ: u64 = (1 << 53) - 1;

/// The seq after `seq`, or `None` once the counter has reached [`MAX_SEQ`].
fn next_seq(seq: u64) -> Option<u64> {
    Option::filter(u64::checked_add(seq, 1), |next| *next <= MAX_SEQ)
}

fn seqs_run_out() -> io::Error {
    io::Error::other("the journal has no seq left")
}

/// Adds `key` to `returning` with the next seq. Returns the seq, or `None`, adding nothing,
/// when no seq is left.
fn push_returning(
    returning: &mut Vec<Slot<ReturningEntry>>,
    seq: &mut u64,
    key: ItemKey,
) -> Option<u64> {
    let next = next_seq(*seq)?;
    *seq = next;
    Vec::push(
        returning,
        Slot::Read(ReturningEntry {
            seq: next,
            key,
            extras: Map::new(),
        }),
    );
    Some(next)
}

/// Puts `key` under `returning` with the next seq, in place of any entry it had. Returns the
/// seq, or `None` when no seq is left.
fn journal_key(section: &mut ProfileSection, seq: &mut u64, key: &ItemKey) -> Option<u64> {
    forget_key(section, key);
    push_returning(&mut section.returning, seq, key.clone())
}

/// Adds `key` to `label`'s window entry, made when there is none with the Layout, `shell` and
/// `repo` of `record`, the target as the registry holds it.
fn hold_key(
    section: &mut ProfileSection,
    label: &str,
    record: Option<&SatelliteRecord>,
    key: &ItemKey,
) {
    let entry = section.windows.iter_mut().find_map(|w| match w {
        Slot::Read(w) if w.label == label => Some(w),
        _ => None,
    });
    match entry {
        Some(window) => Vec::push(&mut window.items, Slot::Read(key.clone())),
        None => {
            let mut extras = Map::new();
            if let Some(record) = record {
                stamp_shell(&mut extras, record.shell, Option::as_deref(&record.repo));
            }
            Vec::push(
                &mut section.windows,
                Slot::Read(PersistedWindow {
                    label: label.to_owned(),
                    kind: SATELLITE_KIND.to_owned(),
                    layout_ref: Option::and_then(record, |r| Option::clone(&r.layout_ref)),
                    items: vec![Slot::Read(key.clone())],
                    bounds: Value::Null,
                    placement: None,
                    extras,
                }),
            );
        }
    }
}

/// The active principal, or `None` when there is none: the writers below that may skip a
/// write then write nothing.
fn active_principal(locked: &Locked<'_>) -> Option<Principal> {
    let sink = Locked::sink(locked);
    PersistSink::principal(&*sink)
}

fn no_principal() -> io::Error {
    io::Error::other("no active profile")
}

/// What a move's commit wrote, so a transfer that fails after it can put the section back.
pub struct MoveWrite {
    principal: Option<Principal>,
    before: Option<ProfileSection>,
    /// The `returning` seq of a move into `main`.
    pub seq: Option<u64>,
}

/// A move's commit write, before ownership changes, under the held lock: `key` leaves every
/// window entry and `returning`, then joins `target`'s entry, or `returning` with the next
/// seq when `target` is `main`. With no data dir nothing persists and the move goes on (logged
/// once per launch); with no active profile, a failed write, or a file this build won't write
/// over (a newer build's, or one it couldn't read; see `update_section`), the move must abort.
pub fn move_write(locked: &mut Locked<'_>, key: &ItemKey, target: &str) -> io::Result<MoveWrite> {
    let sink = Locked::sink(locked);
    let sink = &*sink;
    let mut write = MoveWrite {
        principal: None,
        before: None,
        seq: None,
    };
    if PersistSink::state_dir(sink).is_none() {
        static WARNED: AtomicBool = AtomicBool::new(false);
        if !AtomicBool::swap(&WARNED, true, Ordering::Relaxed) {
            log::warn!(target: "windows", "no data dir: moves are not saved this launch");
        }
        return Ok(write);
    }
    let principal = PersistSink::principal(sink).ok_or_else(no_principal)?;
    let records = Locked::satellite_records(locked);
    let record = Iterator::find(&mut Vec::into_iter(records), |s| s.label == target);
    let mut before = None;
    let mut seq = None;
    let mut run_out = false;
    let placements = Locked::placements(locked);
    update_section(sink, &principal, Some(&placements), |section, journal_seq| {
        let old = section.clone();
        forget_key(section, key);
        if target == MAIN_LABEL {
            seq = journal_key(section, journal_seq, key);
            if Option::is_none(&seq) {
                run_out = true;
                return false;
            }
        } else {
            hold_key(section, target, Option::as_ref(&record), key);
        }
        let changed = *section != old;
        before = Some(old);
        changed
    })?;
    if run_out {
        return Err(seqs_run_out());
    }
    write.principal = Some(principal);
    write.before = before;
    write.seq = seq;
    Ok(write)
}

/// Writes back the section a [`move_write`] replaced, under the held lock.
pub fn undo_move_write(locked: &mut Locked<'_>, write: MoveWrite) -> io::Result<()> {
    let (Some(principal), Some(before)) = (write.principal, write.before) else {
        return Ok(());
    };
    let sink = Locked::sink(locked);
    let placements = Locked::placements(locked);
    update_section(&*sink, &principal, Some(&placements), |section, _| {
        let changed = *section != before;
        *section = before;
        changed
    })
    .map(|_| ())
}

/// Journals a return to `main` in one write, under the held lock: each of `items` leaves its
/// window entry and joins `returning` with the next seq. Returns each item's seq, in order;
/// all `None` with no data dir.
pub fn journal_return(locked: &mut Locked<'_>, items: &[ItemKey]) -> io::Result<Vec<Option<u64>>> {
    let sink = Locked::sink(locked);
    let sink = &*sink;
    let mut seqs: Vec<Option<u64>> = Iterator::collect(items.iter().map(|_| None));
    if PersistSink::state_dir(sink).is_none() || <[ItemKey]>::is_empty(items) {
        return Ok(seqs);
    }
    let principal = PersistSink::principal(sink).ok_or_else(no_principal)?;
    let mut run_out = false;
    let placements = Locked::placements(locked);
    update_section(sink, &principal, Some(&placements), |section, journal_seq| {
        for (key, seq) in items.iter().zip(seqs.iter_mut()) {
            *seq = journal_key(section, journal_seq, key);
            if Option::is_none(seq) {
                run_out = true;
                return false;
            }
        }
        true
    })?;
    if run_out {
        return Err(seqs_run_out());
    }
    Ok(seqs)
}

/// Each of `items`' seq under the active section's `returning`, in order; `None` for a key
/// with no entry, and for every key when the file does not read. Writes nothing. For a `Boot`
/// return whose caller has no seqs; `main_state_applied` reads them with its keys.
pub fn returning_seqs(locked: &Locked<'_>, items: &[ItemKey]) -> Vec<Option<u64>> {
    let sink = Locked::sink(locked);
    let sink = &*sink;
    let section = match (PersistSink::state_dir(sink), PersistSink::principal(sink)) {
        (Some(dir), Some(principal)) => {
            let (mut file, _) = read_windows_file(&dir);
            match BTreeMap::remove(&mut file.profiles, Principal::as_str(&principal)) {
                Some(Slot::Read(section)) => Some(section),
                _ => None,
            }
        }
        _ => None,
    };
    Iterator::collect(items.iter().map(|key| {
        section.as_ref().and_then(|s| {
            s.returning.iter().find_map(|r| match r {
                Slot::Read(r) if r.key == *key => Some(r.seq),
                _ => None,
            })
        })
    }))
}

/// `label`'s window is leaving the registry, under the held lock: its entry drops each key
/// that is under `returning` or held by another entry or another satellite, and goes when
/// it holds nothing more. A key held nowhere else stays, for boot to return. With no active
/// profile nothing is written. Returns whether it wrote.
pub fn drop_entry(locked: &mut Locked<'_>, label: &str) -> io::Result<bool> {
    let Some(principal) = active_principal(locked) else {
        return Ok(false);
    };
    let elsewhere: BTreeSet<ItemKey> = Iterator::collect(
        Locked::satellite_records(locked)
            .into_iter()
            .filter(|s| s.label != label)
            .flat_map(|s| s.items),
    );
    let sink = Locked::sink(locked);
    let placements = Locked::placements(locked);
    update_section(&*sink, &principal, Some(&placements), |section, _| {
        let mut covered = elsewhere;
        let mut at = None;
        // A counted zip, not `enumerate`: crate types define that name too.
        for (i, window) in (0..).zip(&section.windows) {
            match window {
                Slot::Read(w) if w.label == label && at.is_none() => at = Some(i),
                Slot::Read(w) => Extend::extend(
                    &mut covered,
                    w.items.iter().filter_map(|k| match k {
                        Slot::Read(k) => Some(k.clone()),
                        Slot::Raw(_) => None,
                    }),
                ),
                Slot::Raw(_) => {}
            }
        }
        let Some(at) = at else {
            return false;
        };
        Extend::extend(
            &mut covered,
            section.returning.iter().filter_map(|r| match r {
                Slot::Read(r) => Some(r.key.clone()),
                Slot::Raw(_) => None,
            }),
        );
        let Slot::Read(window) = &mut section.windows[at] else {
            return false;
        };
        let before = window.items.len();
        Vec::retain(
            &mut window.items,
            |k| !matches!(k, Slot::Read(k) if covered.contains(k)),
        );
        if Vec::is_empty(&window.items) {
            Vec::remove(&mut section.windows, at);
            return true;
        }
        window.items.len() != before
    })
}

/// Removes `key` from its window entry and from `returning`, under the held lock. With no
/// active profile nothing is written. Returns whether it wrote.
pub fn drop_item(locked: &mut Locked<'_>, key: &ItemKey) -> io::Result<bool> {
    let Some(principal) = active_principal(locked) else {
        return Ok(false);
    };
    write_section(locked, &principal, |section| forget_key(section, key))
}

/// Rewrites each old key of `rekeys` to its new one in the window entries and in `returning`,
/// in one write, under the held lock. It changes only the file: on an error the caller leaves
/// the registry as it is. With no active profile nothing is written. Returns whether it wrote.
pub fn rekey_items(
    locked: &mut Locked<'_>,
    rekeys: &BTreeMap<ItemKey, ItemKey>,
) -> io::Result<bool> {
    let Some(principal) = active_principal(locked) else {
        return Ok(false);
    };
    let new_of = |key: &ItemKey| rekeys.get(key).cloned();
    write_section(locked, &principal, |section| {
        let mut changed = false;
        for window in &mut section.windows {
            if let Slot::Read(window) = window {
                for slot in &mut window.items {
                    if let Slot::Read(key) = slot {
                        if let Some(new) = new_of(&*key) {
                            *key = new;
                            changed = true;
                        }
                    }
                }
            }
        }
        for slot in &mut section.returning {
            if let Slot::Read(entry) = slot {
                if let Some(new) = new_of(&entry.key) {
                    entry.key = new;
                    changed = true;
                }
            }
        }
        changed
    })
}

/// `main` has saved `seqs`' items in its own state for `expected`: their `returning` entries
/// in that section go, under the held lock. A seq names an entry only within its own section,
/// so a confirm for a profile that is no longer active (main applied the seqs, then the
/// profile switched) writes nothing. Writes only when one went, and nothing with no active
/// profile. Returns whether it wrote.
pub fn confirm_main_flush(
    locked: &mut Locked<'_>,
    expected: &Principal,
    seqs: &[u64],
) -> io::Result<bool> {
    let Some(principal) = active_principal(locked) else {
        return Ok(false);
    };
    if principal != *expected {
        log::info!("windows: a main-flush confirm for a profile that is not active is ignored");
        return Ok(false);
    }
    if <[u64]>::is_empty(seqs) {
        return Ok(false);
    }
    let sink = Locked::sink(locked);
    let placements = Locked::placements(locked);
    update_section(&*sink, &principal, Some(&placements), |section, _| {
        let before = section.returning.len();
        Vec::retain(
            &mut section.returning,
            |r| !matches!(r, Slot::Read(r) if seqs.contains(&r.seq)),
        );
        section.returning.len() != before
    })
}

/// `window_confirm_main_flush`: [`confirm_main_flush`] under the registry's lock, around its
/// read and its write.
pub fn main_flush_confirmed(
    registry: &WindowRegistry,
    expected: &Principal,
    seqs: &[u64],
) -> io::Result<bool> {
    let mut locked = WindowRegistry::locked(registry);
    confirm_main_flush(&mut locked, expected, seqs)
}

// ── Boot ─────────────────────────────────────────────────────────────────────────────────

/// Moves every item of `section`'s window entries but `skip`'s under its `returning`, each with
/// the next seq, keeping each entry with `items: []` (a key already returning is not added
/// twice). A key that did not parse stays in its entry, as does a key when no seq is left.
/// Returns how many keys moved.
fn return_section(section: &mut ProfileSection, seq: &mut u64, skip: &BTreeSet<usize>) -> usize {
    let mut returning: BTreeSet<ItemKey> =
        Iterator::collect(section.returning.iter().filter_map(|r| match r {
            Slot::Read(r) => Some(r.key.clone()),
            Slot::Raw(_) => None,
        }));
    let mut moved = 0;
    for (index, window) in Iterator::enumerate(section.windows.iter_mut()) {
        let Slot::Read(window) = window else {
            continue;
        };
        if BTreeSet::contains(skip, &index) {
            continue;
        }
        let (keys, raw): (Vec<_>, Vec<_>) =
            Iterator::partition(std::mem::take(&mut window.items).into_iter(), |k| {
                matches!(k, Slot::Read(_))
            });
        window.items = raw;
        for key in keys {
            let Slot::Read(key) = key else { continue };
            if !BTreeSet::contains(&returning, &key) {
                if Option::is_none(&push_returning(&mut section.returning, seq, key.clone())) {
                    log::warn!(target: "windows", "{} not returned: the journal has no seq left", ItemKey::canonical(&key));
                    Vec::push(&mut window.items, Slot::Read(key));
                    continue;
                }
                BTreeSet::insert(&mut returning, key);
            }
            moved += 1;
        }
    }
    moved
}

/// Moves every satellite item of `principal`'s section under its `returning`, in one write.
/// The profile switch calls it for the new section. Call under the registry's lock.
pub fn boot_return(sink: &dyn PersistSink, principal: &Principal) -> io::Result<usize> {
    let mut moved = 0;
    update_section(sink, principal, None, |section, seq| {
        moved = return_section(section, seq, &<BTreeSet<usize> as Default>::default());
        moved > 0
    })?;
    Ok(moved)
}

const BAK_NOTICE: &str = "Saved windows were damaged, so they were restored from a backup. \
                          Items moved to other windows since then may not have reopened.";
const UNRECOVERABLE_NOTICE: &str =
    "Saved windows couldn't be read. Items that were open in other windows didn't reopen.";
const NEWER_NOTICE: &str = "Saved windows are from a newer version of CodeSense, so they were \
                            left as they are. Items that were open in other windows didn't reopen.";
const READ_ERROR_NOTICE: &str = "Saved windows couldn't be read this time, so they were left as \
                                 they are. Items that were open in other windows didn't reopen.";

fn gone_notice(keys: &[ItemKey]) -> String {
    let names: Vec<&str> = Iterator::collect(
        keys.iter()
            .take(3)
            .map(|k| std::string::String::as_str(&k.id)),
    );
    let more = keys.len().saturating_sub(3);
    let tail = if more > 0 {
        format!(" and {more} more")
    } else {
        std::string::String::new()
    };
    format!(
        "Saved windows of a removed profile were dropped: {}{tail}. The files are unchanged.",
        names.join(", ")
    )
}

/// The known item keys a section holds, in its windows and its `returning`.
fn section_keys(section: &Slot<ProfileSection>) -> Vec<ItemKey> {
    let Slot::Read(section) = section else {
        return Vec::new();
    };
    let held = section.windows.iter().flat_map(|w| match w {
        Slot::Read(w) => Iterator::collect::<Vec<_>>(w.items.iter().filter_map(|k| match k {
            Slot::Read(k) => Some(k.clone()),
            Slot::Raw(_) => None,
        })),
        Slot::Raw(_) => Vec::new(),
    });
    let returning = section.returning.iter().filter_map(|r| match r {
        Slot::Read(r) => Some(r.key.clone()),
        Slot::Raw(_) => None,
    });
    Iterator::collect(held.chain(returning))
}

/// At launch, under the registry's lock: sweeps leftover tmps, reads the file (from `.bak` if
/// it must), loads `main`'s placement, drops the sections of profiles that are gone, and runs
/// the active section's restore steps 1–2 ([`seed_section`]) with tiles on, or moves its
/// items under its `returning` with tiles off, in one write. With no active profile it
/// returns nothing and writes only a recovery, unchanged, so the session's writes start from
/// a file that parses. A newer build's file or a read error is left alone: nothing is
/// returned, restored or written.
pub fn boot(host: &impl WindowHost, registry: &WindowRegistry, tiles_on: bool) {
    let mut locked = WindowRegistry::locked(registry);
    boot_locked(host, &mut locked, tiles_on);
}

fn boot_locked(host: &impl WindowHost, locked: &mut Locked<'_>, tiles_on: bool) {
    let sink = Locked::sink(locked);
    let sink = &*sink;
    let Some(dir) = PersistSink::state_dir(sink) else {
        return;
    };
    sweep_tmp(&dir);
    let (mut file, source) = read_windows_file(&dir);
    match source {
        ReadSource::Bak => Locked::push_notice(locked, BAK_NOTICE.to_owned()),
        ReadSource::Unrecoverable => Locked::push_notice(locked, UNRECOVERABLE_NOTICE.to_owned()),
        ReadSource::Newer => {
            Locked::push_notice(locked, NEWER_NOTICE.to_owned());
            return;
        }
        ReadSource::ReadError => {
            Locked::push_notice(locked, READ_ERROR_NOTICE.to_owned());
            return;
        }
        ReadSource::Main | ReadSource::Missing => {}
    }
    // `main`'s place, whatever the profile and the tiles flag: `.setup()` places `main` with it.
    if let Some(placement) = placement_of(&file.main_placement) {
        Locked::set_placement(locked, MAIN_LABEL, placement);
    }
    // A recovered file is rewritten now, so this session's writes start from a main file
    // that parses, with or without an active profile.
    let recovered = matches!(source, ReadSource::Bak | ReadSource::Unrecoverable);
    let Some(principal) = PersistSink::principal(sink) else {
        log::info!(target: "windows", "no active profile: boot returns nothing");
        if recovered {
            file.schema_version = u64::max(file.schema_version, SCHEMA_VERSION);
            if let Err(e) = write_windows_file(sink, &dir, &file) {
                log::warn!(target: "windows", "boot recovery write failed: {e}");
            }
        }
        return;
    };
    let mut changed = recovered;
    if let Some(known) = PersistSink::known_principals(sink) {
        let known: BTreeSet<&str> = Iterator::collect(known.iter().map(Principal::as_str));
        let gone: Vec<String> = Iterator::collect(
            file.profiles
                .keys()
                .filter(|p| !known.contains(std::string::String::as_str(p)))
                .cloned(),
        );
        for p in gone {
            if let Some(section) = BTreeMap::remove(&mut file.profiles, &p) {
                let keys = section_keys(&section);
                log::info!(target: "windows", "dropped the section of a removed profile ({} items)", keys.len());
                if !Vec::is_empty(&keys) {
                    Locked::push_notice(locked, gone_notice(&keys));
                }
                changed = true;
            }
        }
    }
    let mut seeded = Vec::new();
    if let Some(Slot::Read(section)) =
        BTreeMap::get_mut(&mut file.profiles, Principal::as_str(&principal))
    {
        if tiles_on {
            let (labels, rewritten) =
                seed_section(host, locked, section, &mut file.journal_seq);
            seeded = labels;
            changed |= rewritten;
        } else {
            let none = <BTreeSet<usize> as Default>::default();
            changed |= return_section(section, &mut file.journal_seq, &none) > 0;
        }
    }
    if changed {
        file.schema_version = u64::max(file.schema_version, SCHEMA_VERSION);
        if let Err(e) = write_windows_file(sink, &dir, &file) {
            // The file still lists the seeded items in their entries, as the registry holds
            // them, so nothing opens twice.
            log::warn!(target: "windows", "boot write failed: {e}");
        }
    }
    Locked::queue_restore(locked, seeded);
}

// ── Restore ──────────────────────────────────────────────────────────────────────────────

/// Restore's step 2 on `section`, under the registry's lock: each satellite entry with an item
/// and a satellite's label that is not already a window is seeded into the registry
/// (`Locked::add_seeded_satellite`, with its items, Layout and home placement); every other
/// entry's items go under `returning` as `boot_return` moves them, and an entry of a known
/// kind left with no item is dropped. Entries are told apart by index, so a second entry with a
/// seeded entry's label returns its items. Returns the labels seeded, and whether the section
/// changed.
fn seed_section(
    host: &impl WindowHost,
    locked: &mut Locked<'_>,
    section: &mut ProfileSection,
    seq: &mut u64,
) -> (Vec<String>, bool) {
    let mut seeded = Vec::new();
    let mut seeded_at = <BTreeSet<usize> as Default>::default();
    // An entry on a repo that is no longer attached: its items return and it goes. A list that
    // could not be read drops nothing.
    let attached = PersistSink::attached_repos(&*Locked::sink(locked));
    let unattached = |w: &PersistedWindow| {
        Option::is_some_and(saved_repo(w), |repo| {
            Option::is_some_and(attached.as_ref(), |a| !BTreeSet::contains(a, &repo))
        })
    };
    let mut dropped_at = <BTreeSet<usize> as Default>::default();
    for (index, window) in Iterator::enumerate(<[_]>::iter(&section.windows)) {
        let Slot::Read(window) = window else {
            continue;
        };
        if window_kind(window) != PersistedKind::Satellite {
            continue;
        }
        if unattached(window) {
            log::warn!(target: "windows", "a saved window's repo is no longer attached: its items return to main");
            BTreeSet::insert(&mut dropped_at, index);
            continue;
        }
        let items: Vec<ItemKey> =
            Iterator::collect(<[_]>::iter(&window.items).filter_map(|k| match k {
                Slot::Read(k) => Some(k.clone()),
                Slot::Raw(_) => None,
            }));
        // A shell window comes back with no items: it shows its Layout.
        let shell = saved_shell(window);
        if Vec::is_empty(&items) && !shell {
            continue;
        }
        let label = &window.label;
        if !is_satellite_label(label) || Locked::has_window(locked, label) {
            log::warn!(target: "windows", "a saved window's label is not a free satellite label: its {} items return to main", items.len());
            continue;
        }
        let seed = Seed {
            items,
            layout_ref: Option::clone(&window.layout_ref),
            shell,
            repo: saved_repo(window),
            placement: placement_of(&window.placement),
        };
        match Locked::add_seeded_satellite(locked, host, label, seed) {
            Ok(_) => {
                Vec::push(&mut seeded, label.clone());
                BTreeSet::insert(&mut seeded_at, index);
            }
            Err(e) => log::warn!(target: "windows", "{label} not restored: {e}"),
        }
    }
    let moved = return_section(section, seq, &seeded_at);
    let before = section.windows.len();
    let mut index = 0;
    Vec::retain(&mut section.windows, |w| {
        let keep = match w {
            Slot::Read(w) => {
                BTreeSet::contains(&seeded_at, &index)
                    || window_kind(w) == PersistedKind::Unknown
                    || (!BTreeSet::contains(&dropped_at, &index)
                        && (!Vec::is_empty(&w.items) || saved_shell(w)))
            }
            Slot::Raw(_) => true,
        };
        index += 1;
        keep
    });
    let changed = moved > 0 || section.windows.len() != before;
    (seeded, changed)
}

/// Restores the active section after a profile switch, steps 1–2 (`select_local_profile` has
/// flushed the old profile's geometry and returned its satellites): with tiles on the section
/// is seeded ([`seed_section`]) and its windows build at `main`'s next `window_ready`
/// ([`build_restored`]); with tiles off its items go under `returning` (`boot_return`). An
/// error never fails the switch: it is logged, the entries already seeded are taken out, and
/// the section's items go through `boot_return`, so nothing opens twice.
pub fn restore_active_section(host: &impl WindowHost, registry: &WindowRegistry, tiles_on: bool) {
    let mut locked = WindowRegistry::locked(registry);
    let sink = Locked::sink(&locked);
    let Some(principal) = PersistSink::principal(&*sink) else {
        return;
    };
    if tiles_on {
        let mut seeded = Vec::new();
        let written = update_section(&*sink, &principal, None, |section, seq| {
            let (labels, changed) = seed_section(host, &mut locked, section, seq);
            seeded = labels;
            changed
        });
        match written {
            Ok(_) => {
                log::info!(target: "windows", "{} saved windows restore after the switch", seeded.len());
                Locked::queue_restore(&mut locked, seeded);
                return;
            }
            Err(e) => {
                log::warn!(target: "windows", "saved windows not restored after the switch: {e}");
                for label in &seeded {
                    Locked::unseed(&mut locked, host, label);
                }
            }
        }
    }
    match boot_return(&*sink, &principal) {
        Ok(0) => {}
        Ok(moved) => log::info!(target: "windows", "{moved} saved items return after the switch"),
        Err(e) => log::warn!(target: "windows", "saved windows not returned after the switch: {e}"),
    }
}

/// Restore's step 4, at `main`'s `window_ready`: builds the seeded windows one after another,
/// each at `place(..)` with its home placement (or next to `main` without one), outside the
/// lock. Each built window gets its own `MoveTimer::Restore`; one that cannot be built fails
/// at once ([`fail_restore`]).
pub fn build_restored(host: &impl LifecycleHost, registry: &WindowRegistry) {
    let labels = Locked::take_restore_builds(&mut WindowRegistry::locked(registry));
    for label in labels {
        let saved = {
            let locked = WindowRegistry::locked(registry);
            if !Locked::is_restoring(&locked, &label) || !Locked::has_window(&locked, &label) {
                continue;
            }
            Locked::placement_of(&locked, &label)
        };
        let anchor = Anchor::Monitor(MoveHost::window_monitor(host, MAIN_LABEL));
        let placed = placement::place(
            saved.as_ref(),
            anchor,
            &MoveHost::monitors(host),
            CoordSpace::native(),
        );
        match MoveHost::create_window(host, &label, &placed) {
            Ok(()) => MoveHost::schedule(host, PENDING_TIMEOUT_MS, MoveTimer::Restore(label)),
            Err(e) => {
                log::warn!(target: "windows", "restored window {label} not built: {e}");
                fail_restore(host, registry, &label);
            }
        }
    }
}

/// A restored window's `MoveTimer::Restore` fired: if it has not sent `window_ready`, it fails.
pub fn restore_timed_out(host: &impl LifecycleHost, registry: &WindowRegistry, label: &str) {
    let restoring = Locked::is_restoring(&WindowRegistry::locked(registry), label);
    if restoring {
        log::warn!(target: "windows", "restored window {label} sent no window_ready in time");
        fail_restore(host, registry, label);
    }
}

/// The failed-restore sequence: `label`'s items return to `main` as `failed_restore`
/// (journaled), then its entry goes, then its window is destroyed outside the lock, then the
/// lifecycle hears a satellite left. It leaves the restoring set. A window whose entry is
/// already gone is still destroyed. Before `main` has shown itself once the app never
/// backgrounds: at launch `main` is hidden until its state is applied and it shows itself, so
/// a restore that times out in between must not take a hidden `main` for one the person hid.
fn fail_restore(host: &impl LifecycleHost, registry: &WindowRegistry, label: &str) {
    let mut locked = WindowRegistry::locked(registry);
    Locked::restored(&mut locked, label);
    if !Locked::has_window(&locked, label) {
        drop(locked);
        MoveHost::destroy_window(host, label);
        return;
    }
    let labels = [label.to_owned()];
    returns::return_and_remove_locked(host, &mut locked, &labels, ReturnReason::FailedRestore);
    let main_shown = Locked::main_shown(&locked);
    drop(locked);
    MoveHost::destroy_window(host, label);
    if main_shown {
        lifecycle::on_satellite_removed(host, registry);
    }
}

// ── Main's state applied: the re-send ────────────────────────────────────────────────────

/// An entry still returning to `main`, as `window_returning` answers.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Owed {
    pub seq: u64,
    pub key: ItemKey,
}

/// The active section's `returning` entries, under the registry's lock: the only seqs `main`
/// may confirm, each for its own key, whatever a `window:items-returned` event claims. Empty
/// with no data dir or profile, or when the file does not read. Writes nothing.
pub fn returning_entries(registry: &WindowRegistry) -> Vec<Owed> {
    returning_owed(&WindowRegistry::locked(registry))
}

/// [`returning_entries`] under a lock the caller holds.
pub fn returning_owed(locked: &Locked<'_>) -> Vec<Owed> {
    let sink = Locked::sink(locked);
    let sink = &*sink;
    let (Some(dir), Some(principal)) = (PersistSink::state_dir(sink), PersistSink::principal(sink))
    else {
        return Vec::new();
    };
    let (file, _) = read_windows_file(&dir);
    let mut owed = Vec::new();
    if let Some(Slot::Read(section)) = BTreeMap::get(&file.profiles, Principal::as_str(&principal))
    {
        for entry in &section.returning {
            if let Slot::Read(entry) = entry {
                Vec::push(
                    &mut owed,
                    Owed {
                        seq: entry.seq,
                        key: entry.key.clone(),
                    },
                );
            }
        }
    }
    owed
}

/// The answer to `window_main_state_applied`: notices for `main` to show, each once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MainStateApplied {
    pub notices: Vec<String>,
}

/// `main` has applied its persisted state (or failed to). Clears a profile switch's freeze,
/// then sends the active section's `returning` to `main` as one `window:items-returned
/// {reason: boot}` with each entry's seq, every call until `main` confirms them; a key a
/// satellite holds now is not sent. Writes nothing.
pub fn main_state_applied(host: &impl MoveHost, registry: &WindowRegistry) -> MainStateApplied {
    let mut locked = WindowRegistry::locked(registry);
    Locked::unfreeze_switch(&mut locked);
    let notices = Locked::take_notices(&mut locked);
    let sink = Locked::sink(&locked);
    let sink = &*sink;
    let (Some(dir), Some(principal)) = (PersistSink::state_dir(sink), PersistSink::principal(sink))
    else {
        return MainStateApplied { notices };
    };
    // One read for the keys and their seqs.
    let (file, _) = read_windows_file(&dir);
    let mut keys = Vec::new();
    let mut seqs = Vec::new();
    if let Some(Slot::Read(section)) = BTreeMap::get(&file.profiles, Principal::as_str(&principal))
    {
        for entry in &section.returning {
            if let Slot::Read(entry) = entry {
                if Locked::item_owner(&locked, &entry.key) == MAIN_LABEL {
                    Vec::push(&mut keys, entry.key.clone());
                    Vec::push(&mut seqs, entry.seq);
                }
            }
        }
    }
    if !Vec::is_empty(&keys) {
        returns::resend_locked(host, &mut locked, &keys, &seqs);
    }
    MainStateApplied { notices }
}

// ── Quit ─────────────────────────────────────────────────────────────────────────────────

/// The first step of the one quit order, before `app:quit-flush`: under one lock, freezes
/// membership for the quit and aborts every move in flight (`quit`), then destroys the
/// half-made windows once the lock is released. Returns the labels the flush step asks: every
/// registered window, `main` included.
pub fn quit_freeze(host: &impl MoveHost, registry: &WindowRegistry) -> Vec<String> {
    let mut locked = WindowRegistry::locked(registry);
    Locked::freeze_membership(&mut locked, Frozen::Quit);
    let destroy = moves::abort_all_moves_locked(&mut locked, host, "quit");
    drop(locked);
    for label in destroy {
        MoveHost::destroy_window(host, &label);
    }
    let mut labels = Locked::window_labels(&WindowRegistry::locked(registry));
    if !labels.iter().any(|l| l == MAIN_LABEL) {
        labels.insert(0, MAIN_LABEL.to_owned());
    }
    labels
}

/// Asks each of `labels` to flush, then waits for `answer` once, capped at 500 ms.
pub async fn quit_flush_step(
    host: &impl MoveHost,
    labels: &[String],
    answer: tokio::sync::oneshot::Receiver<()>,
) {
    for label in labels {
        MoveHost::send_event(host, label, QUIT_FLUSH_EVENT, Value::Null);
    }
    crate::exit_coordinator::wait_for_flush(answer).await;
}

/// The windows of a section rewritten from the registry: each satellite's entry keeps its
/// old extras, bounds and unparsed keys; an entry no registry satellite owns stays only if it
/// still holds something, has a newer kind, or did not parse.
fn rewrite_windows(section: &mut ProfileSection, satellites: &[SatelliteRecord]) {
    let mut old: BTreeMap<String, PersistedWindow> = BTreeMap::new();
    let mut kept = Vec::new();
    for slot in std::mem::take(&mut section.windows) {
        match slot {
            Slot::Read(w) => {
                let live = Iterator::any(&mut satellites.iter(), |s| s.label == w.label);
                if live {
                    BTreeMap::insert(&mut old, w.label.clone(), w);
                } else if window_kind(&w) == PersistedKind::Unknown
                    || !Vec::is_empty(&w.items)
                    || saved_shell(&w)
                {
                    Vec::push(&mut kept, Slot::Read(w));
                }
            }
            raw => Vec::push(&mut kept, raw),
        }
    }
    for s in satellites {
        let prior = BTreeMap::remove(&mut old, &s.label);
        let (bounds, placement, extras, raw_items) = match prior {
            Some(p) => (
                p.bounds,
                p.placement,
                p.extras,
                Iterator::collect::<Vec<_>>(
                    p.items.into_iter().filter(|k| matches!(k, Slot::Raw(_))),
                ),
            ),
            None => (Value::Null, None, Map::new(), Vec::new()),
        };
        let mut items: Vec<Slot<ItemKey>> =
            Iterator::collect(s.items.iter().cloned().map(Slot::Read));
        Vec::extend(&mut items, raw_items);
        let mut extras = extras;
        stamp_shell(&mut extras, s.shell, s.repo.as_deref());
        Vec::push(
            &mut section.windows,
            Slot::Read(PersistedWindow {
                label: s.label.clone(),
                kind: SATELLITE_KIND.to_owned(),
                layout_ref: s.layout_ref.clone(),
                items,
                bounds,
                placement,
                extras,
            }),
        );
    }
    Vec::extend(&mut section.windows, kept);
}

/// The quit write, in the drain's last hook: a waiting geometry write first, then the active
/// section's windows from the registry with their placements, `returning` as it is, logged
/// with its duration. With no active profile it writes nothing.
pub fn quit_write(registry: &WindowRegistry) {
    let started = std::time::Instant::now();
    let mut locked = WindowRegistry::locked(registry);
    // A geometry write still waiting goes first, to the profile it was made in.
    if let Some(waiting) = Option::take(Locked::geometry(&mut locked)) {
        write_geometry(&locked, waiting);
    }
    let sink = Locked::sink(&locked);
    let Some(principal) = PersistSink::principal(&*sink) else {
        log::info!(target: "windows", "no active profile: quit writes nothing");
        return;
    };
    let satellites = Locked::satellite_records(&locked);
    let placements = Locked::placements(&locked);
    let outcome = update_section(&*sink, &principal, Some(&placements), |section, _| {
        let before = section.clone();
        rewrite_windows(section, &satellites);
        *section != before
    });
    let ms = started.elapsed().as_millis();
    match outcome {
        Ok(_) => {
            log::info!(target: "windows", "quit write: {} satellites in {ms} ms", satellites.len())
        }
        Err(e) => log::warn!(target: "windows", "quit write failed after {ms} ms: {e}"),
    }
}

// ── Geometry ─────────────────────────────────────────────────────────────────────────────

/// The geometry debounce: at most one write per this long, and the last placement wins.
pub const GEOMETRY_DEBOUNCE_MS: u64 = 500;

/// A geometry write waiting for its debounce: the profile whose section it goes to, bound when
/// it was scheduled, and the placements it carries.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingGeometry {
    principal: Option<Principal>,
    placements: Placements,
}

/// The person moved, sized or maximized `label`, under the held lock. `read` is the placement
/// the hook read from the window; when `maximized` the normal bounds already saved are kept and
/// only `maximized` changes. Records the placement and schedules its write. Returns whether the
/// caller arms the debounce timer ([`GEOMETRY_DEBOUNCE_MS`], then [`flush_geometry`]).
pub fn person_placed(
    locked: &mut Locked<'_>,
    label: &str,
    maximized: bool,
    read: Option<Placement>,
) -> bool {
    let saved = Locked::placement_of(locked, label);
    let placement = match (maximized, Option::clone(&saved), read) {
        (true, Some(mut normal), _) | (true, None, Some(mut normal)) => {
            normal.maximized = true;
            normal
        }
        (false, _, Some(placement)) => placement,
        (_, _, None) => return false,
    };
    if Option::as_ref(&saved) == Some(&placement) {
        return false;
    }
    geometry_changed(locked, label, placement)
}

/// What the window-event hook read of a window before taking the registry lock: its state, the
/// monitors, and the placement it reports (`None` when a getter failed or no monitor is known).
pub struct Seen<'m> {
    pub state: WindowState,
    pub maximized: bool,
    pub monitors: &'m [MonitorInfo],
    pub read: Option<Placement>,
}

/// A `Moved`, `Resized` or `ScaleFactorChanged` of `label`, under the held lock: classified on
/// the window's tracked monitor ([`placement::classify`]), and recorded only when the person's.
/// A person's move of a window at home holds the home it replaced (the earliest still held), so
/// the monitor step can revert it when its monitor turns out gone; a person's move of a rescued
/// window is its home at once. Returns the class and whether the caller arms the debounce timer.
pub fn window_moved(
    locked: &mut Locked<'_>,
    label: &str,
    seen: Seen<'_>,
    now: Instant,
) -> (Classified, bool) {
    let home = Locked::placement_of(locked, label);
    let rescued_on = Locked::rescued_on_of(locked, label);
    let listed = placement::tracked_listed(
        Option::as_ref(&home),
        Option::as_ref(&rescued_on),
        seen.monitors,
    );
    let settling = Locked::settling(locked, label, now);
    let class = placement::classify(seen.state, seen.maximized, settling, listed);
    let Classified::Person { maximized } = class else {
        return (class, false);
    };
    let home_zoomed = home.as_ref().is_some_and(|h| h.maximized);
    let arm = match (
        maximized && Option::is_some(&rescued_on) && !home_zoomed,
        seen.read,
    ) {
        // A rescued window's saved normal bounds are on the monitor it left; its bounds on the
        // rescue monitor are its home now, so the next event doesn't take it for the OS's. A
        // home already maximized keeps its bounds and stays rescued.
        (true, Some(mut read)) => {
            read.maximized = true;
            geometry_changed(locked, label, read)
        }
        (_, read) => person_placed(locked, label, maximized, read),
    };
    if Locked::placement_of(locked, label) == home {
        return (class, arm);
    }
    match (rescued_on, home) {
        (Some(_), _) => {
            Locked::set_rescued_on(locked, label, None);
            Locked::set_previous_home(locked, label, None);
        }
        (None, Some(old)) => {
            let held = Locked::previous_home_of(locked, label)
                .is_some_and(|(_, at)| placement::previous_home_held(at, now));
            if !held {
                Locked::set_previous_home(locked, label, Some((old, now)));
            }
        }
        (None, None) => {}
    }
    (class, arm)
}

/// Records `label`'s placement and schedules the debounced write, binding the active profile
/// now: a write still waiting for another profile is written first. Returns whether the caller
/// arms the timer (none was armed).
pub fn geometry_changed(locked: &mut Locked<'_>, label: &str, placement: Placement) -> bool {
    if !Locked::set_placement(locked, label, placement) {
        return false;
    }
    let principal = active_principal(locked);
    let placements = Locked::placements(locked);
    let waiting = Option::take(Locked::geometry(locked));
    let armed = Option::is_some(&waiting);
    if let Some(waiting) = waiting {
        if waiting.principal != principal {
            write_geometry(locked, waiting);
        }
    }
    *Locked::geometry(locked) = Some(PendingGeometry {
        principal,
        placements,
    });
    !armed
}

/// Writes a waiting geometry write now: the debounce's timer, the quit, and a profile switch
/// before its principal changes. Nothing waiting writes nothing.
pub fn flush_geometry(registry: &WindowRegistry) {
    let mut locked = WindowRegistry::locked(registry);
    if let Some(waiting) = Option::take(Locked::geometry(&mut locked)) {
        write_geometry(&locked, waiting);
    }
}

/// One geometry write: the bound profile's section gets its windows' placements, and the file
/// `mainPlacement`. With no profile bound only `mainPlacement` is written.
fn write_geometry(locked: &Locked<'_>, waiting: PendingGeometry) {
    let sink = Locked::sink(locked);
    let outcome = match &waiting.principal {
        Some(principal) => {
            update_section(&*sink, principal, Some(&waiting.placements), |_, _| false)
        }
        None => write_main_placement(&*sink, &waiting.placements),
    };
    if let Err(e) = outcome {
        log::warn!(target: "windows", "window places not saved: {e}");
    }
}

/// Writes only `mainPlacement`, for a write with no active profile.
fn write_main_placement(sink: &dyn PersistSink, placements: &Placements) -> io::Result<bool> {
    let Some(dir) = PersistSink::state_dir(sink) else {
        return Ok(false);
    };
    let (mut file, source) = read_windows_file(&dir);
    if !matches!(source, ReadSource::Main | ReadSource::Missing) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the windows file was not read cleanly; nothing written until the next launch recovers it",
        ));
    }
    if !stamp_main(&mut file, placements) {
        return Ok(false);
    }
    file.schema_version = u64::max(file.schema_version, SCHEMA_VERSION);
    write_windows_file(sink, &dir, &file)?;
    Ok(true)
}

#[cfg(test)]
pub(crate) mod bench {
    use super::*;
    use crate::windows::moves::MoveTimer;
    use crate::windows::placement::{MonitorInfo, Placed};
    use crate::windows::registry::{WindowHost, WindowSlice};
    use std::cell::RefCell;
    use std::sync::Mutex;

    /// A sink over a temp dir that can fail a write, have no principal, die at a kill point
    /// (every later write fails, as after a crash) or stage the tmp and die before the rename.
    pub struct Fake {
        pub dir: Arc<tempfile::TempDir>,
        /// No data dir: the sink persists nothing.
        pub no_dir: Mutex<bool>,
        pub principal: Mutex<Option<Principal>>,
        pub known: Mutex<Option<Vec<Principal>>>,
        pub fail_writes: Mutex<bool>,
        /// How many of the next writes fail before writes work again.
        pub fail_next: Mutex<usize>,
        pub kill_at: Mutex<Option<KillPoint>>,
        pub stage_then_die: Mutex<bool>,
        pub dead: Mutex<bool>,
        pub writes: Mutex<Vec<PathBuf>>,
        /// Each `windows.json` written, parsed, in write order.
        pub written: Mutex<Vec<Value>>,
        /// The attached repos `attached_repos` reads; `None` reads as a failed read.
        pub attached: Mutex<Option<BTreeSet<String>>>,
    }

    impl Fake {
        pub fn new(principal: &str) -> Arc<Self> {
            Self::in_dir(Arc::new(tempfile::tempdir().unwrap()), principal)
        }

        pub fn in_dir(dir: Arc<tempfile::TempDir>, principal: &str) -> Arc<Self> {
            Arc::new(Self {
                dir,
                no_dir: Mutex::new(false),
                principal: Mutex::new(Some(Principal::from(principal))),
                known: Mutex::new(None),
                fail_writes: Mutex::new(false),
                fail_next: Mutex::new(0),
                kill_at: Mutex::new(None),
                stage_then_die: Mutex::new(false),
                dead: Mutex::new(false),
                writes: Mutex::new(Vec::new()),
                written: Mutex::new(Vec::new()),
                attached: Mutex::new(None),
            })
        }

        /// The same dir after a crash: a fresh sink under `principal`.
        pub fn reboot(&self, principal: &str) -> Arc<Self> {
            Self::in_dir(Arc::clone(&self.dir), principal)
        }

        pub fn tmps(&self) -> usize {
            std::fs::read_dir(self.dir.path())
                .unwrap()
                .flatten()
                .filter(|e| is_tmp(&e.file_name().to_string_lossy()))
                .count()
        }

        pub fn path(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }

        pub fn file(&self) -> Value {
            serde_json::from_slice(&std::fs::read(self.path(WINDOWS_FILE)).unwrap()).unwrap()
        }

        pub fn bytes(&self, name: &str) -> Option<Vec<u8>> {
            std::fs::read(self.path(name)).ok()
        }

        pub fn put(&self, name: &str, value: &Value) {
            std::fs::write(self.path(name), serde_json::to_vec_pretty(value).unwrap()).unwrap();
        }

        /// Writes the windows file itself, for a test outside this module.
        pub fn put_file(&self, value: &Value) {
            self.put(WINDOWS_FILE, value);
        }

        pub fn put_raw(&self, name: &str, bytes: &[u8]) {
            std::fs::write(self.path(name), bytes).unwrap();
        }

        pub fn write_count(&self) -> usize {
            self.writes.lock().unwrap().len()
        }
    }

    impl PersistSink for Fake {
        fn state_dir(&self) -> Option<PathBuf> {
            (!*self.no_dir.lock().unwrap()).then(|| self.dir.path().to_path_buf())
        }

        fn principal(&self) -> Option<Principal> {
            self.principal.lock().unwrap().clone()
        }

        fn write(&self, dest: &Path, bytes: &[u8]) -> io::Result<()> {
            if *self.dead.lock().unwrap() || *self.fail_writes.lock().unwrap() {
                return Err(io::Error::other("injected write failure"));
            }
            {
                let mut fail_next = self.fail_next.lock().unwrap();
                if *fail_next > 0 {
                    *fail_next -= 1;
                    return Err(io::Error::other("injected write failure"));
                }
            }
            if *self.stage_then_die.lock().unwrap() {
                let mut tmp = dest.as_os_str().to_owned();
                tmp.push(".tmp.00000000deadbeef");
                std::fs::write(&tmp, bytes)?;
                *self.dead.lock().unwrap() = true;
                return Err(io::Error::other("killed between stage and rename"));
            }
            self.writes.lock().unwrap().push(dest.to_path_buf());
            if dest.file_name() == Some(std::ffi::OsStr::new(WINDOWS_FILE)) {
                if let Ok(value) = serde_json::from_slice::<Value>(bytes) {
                    self.written.lock().unwrap().push(value);
                }
            }
            crate::content_engine::atomic_io::write_tmp_plain_fsync_rename(dest, bytes)
                .map_err(|e| io::Error::other(e.to_string()))
        }

        fn kill_point(&self, point: KillPoint) {
            if *self.kill_at.lock().unwrap() == Some(point) {
                *self.dead.lock().unwrap() = true;
            }
        }

        fn attached_repos(&self) -> Option<BTreeSet<String>> {
            self.attached.lock().unwrap().clone()
        }

        fn known_principals(&self) -> Option<Vec<Principal>> {
            self.known.lock().unwrap().clone()
        }
    }

    #[derive(Debug, Clone, PartialEq)]
    pub enum Fx {
        Slice(String),
        Event(String, String, Value),
        Created(String),
        Destroyed(String),
    }

    /// Records slices, events and windows made and destroyed.
    #[derive(Default)]
    pub struct Rec {
        pub fx: RefCell<Vec<Fx>>,
        /// The monitors the host reports; the labels whose build fails.
        pub monitors: Vec<MonitorInfo>,
        pub fail_create: RefCell<BTreeSet<String>>,
        /// Each window built with the `Placed` it was built at, and each timer scheduled.
        pub placed: RefCell<Vec<(String, Placed)>>,
        pub timers: RefCell<Vec<MoveTimer>>,
    }

    impl Rec {
        /// The `window:items-returned` payloads sent to `main`.
        pub fn returned(&self) -> Vec<Value> {
            Iterator::collect(self.fx.borrow().iter().filter_map(|f| match f {
                Fx::Event(label, event, payload)
                    if label == MAIN_LABEL && event == moves::ITEMS_RETURNED_EVENT =>
                {
                    Some(payload.clone())
                }
                _ => None,
            }))
        }

        pub fn clear(&self) {
            self.fx.borrow_mut().clear();
        }
    }

    impl WindowHost for Rec {
        fn send_slice(&self, slice: &WindowSlice) {
            self.fx.borrow_mut().push(Fx::Slice(slice.label.clone()));
        }

        fn focus(&self, _: &str) {}
    }

    /// The watchdog's give-up reaches the lifecycle; nothing here hides or shows a window.
    impl crate::windows::lifecycle::LifecycleHost for Rec {
        fn main_hidden(&self) -> bool {
            false
        }

        fn hide_main(&self) {}

        fn show_main_window(&self) {}

        fn set_app_visible(&self, _: bool) {}

        fn exit(&self) {}
    }

    impl MoveHost for Rec {
        fn send_event(&self, label: &str, event: &str, payload: Value) {
            self.fx
                .borrow_mut()
                .push(Fx::Event(label.to_owned(), event.to_owned(), payload));
        }

        fn window_exists(&self, _: &str) -> bool {
            true
        }

        fn monitors(&self) -> Vec<MonitorInfo> {
            self.monitors.clone()
        }

        fn create_window(&self, label: &str, placed: &Placed) -> Result<(), String> {
            if self.fail_create.borrow().contains(label) {
                return Err("no display".to_owned());
            }
            self.fx.borrow_mut().push(Fx::Created(label.to_owned()));
            self.placed
                .borrow_mut()
                .push((label.to_owned(), placed.clone()));
            Ok(())
        }

        fn destroy_window(&self, label: &str) {
            self.fx.borrow_mut().push(Fx::Destroyed(label.to_owned()));
        }

        fn schedule(&self, _: u64, timer: MoveTimer) {
            self.timers.borrow_mut().push(timer);
        }
    }

    pub fn key(kind: &str, id: &str) -> ItemKey {
        ItemKey {
            kind: kind.into(),
            team: "acme:docs".into(),
            id: id.into(),
        }
    }

    pub fn tab(id: &str) -> ItemKey {
        key("tab", id)
    }

    /// A registry over `sink` with a ready satellite per `(label, layout, keys)`.
    pub fn reg(
        sink: &Arc<Fake>,
        windows: &[(&str, Option<&str>, &[ItemKey])],
    ) -> (WindowRegistry, Rec) {
        let rec = Rec::default();
        let reg = WindowRegistry::with_persist_sink(Arc::clone(sink) as Arc<dyn PersistSink>);
        for (label, layout, keys) in windows {
            reg.add_satellite(&rec, label).unwrap();
            reg.ready(&rec, label).unwrap();
            if let Some(layout) = layout {
                reg.set_layout(&rec, MAIN_LABEL, label, Some((*layout).to_owned()))
                    .unwrap();
            }
            for k in *keys {
                reg.reassign_item(&rec, k, label).unwrap();
            }
        }
        rec.clear();
        (reg, rec)
    }

    /// A section as JSON: `windows` from `(label, layout, keys)`, `returning` from `(seq, key)`.
    pub fn section(
        windows: &[(&str, Option<&str>, &[ItemKey])],
        returning: &[(u64, ItemKey)],
    ) -> Value {
        serde_json::json!({
            "windows": windows.iter().map(|(label, layout, keys)| serde_json::json!({
                "label": label, "kind": "satellite", "layoutRef": layout,
                "items": keys, "bounds": null,
            })).collect::<Vec<_>>(),
            "returning": returning.iter().map(|(seq, key)| serde_json::json!({"seq": seq, "key": key}))
                .collect::<Vec<_>>(),
        })
    }

    pub fn file_of(seq: u64, profiles: Value) -> Value {
        serde_json::json!({ "schemaVersion": SCHEMA_VERSION, "journalSeq": seq, "profiles": profiles })
    }

    /// The keys under `principal`'s `returning`, in order.
    pub fn returning(file: &Value, principal: &str) -> Vec<ItemKey> {
        let entries = file["profiles"][principal]["returning"].as_array();
        entries
            .into_iter()
            .flatten()
            .map(|e| serde_json::from_value::<ItemKey>(e["key"].clone()).unwrap())
            .collect()
    }

    /// The keys under `principal`'s window entries, by label.
    pub fn held(file: &Value, principal: &str) -> BTreeMap<String, Vec<ItemKey>> {
        file["profiles"][principal]["windows"]
            .as_array()
            .map(|w| {
                w.iter()
                    .map(|e| {
                        let keys: Vec<ItemKey> = e["items"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|k| serde_json::from_value(k.clone()).unwrap())
                            .collect();
                        (e["label"].as_str().unwrap().to_owned(), keys)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The items of every `window:items-returned {reason: boot}` sent, flattened.
    pub fn boot_sent(rec: &Rec) -> Vec<ItemKey> {
        rec.returned()
            .into_iter()
            .filter(|p| p["reason"] == "boot")
            .flat_map(|p| {
                p["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|k| serde_json::from_value::<ItemKey>(k.clone()).unwrap())
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    /// A launch: a fresh registry over `sink`, the boot, and `main` applying its state.
    pub fn launch(sink: &Arc<Fake>) -> (WindowRegistry, Rec, MainStateApplied) {
        let (reg, rec) = reg(sink, &[]);
        boot(&rec, &reg, false);
        let applied = main_state_applied(&rec, &reg);
        (reg, rec, applied)
    }

    /// [`reg`] with the file written to match it, as after the moves that filled it.
    pub fn live(
        sink: &Arc<Fake>,
        windows: &[(&str, Option<&str>, &[ItemKey])],
    ) -> (WindowRegistry, Rec) {
        let (reg, rec) = reg(sink, windows);
        quit_write(&reg);
        (reg, rec)
    }

    /// Moves `key` from `from` to `to` and acks the hand-off at once.
    pub fn commit(
        rec: &Rec,
        reg: &WindowRegistry,
        from: &str,
        key: &ItemKey,
        to: &str,
    ) -> moves::AckOutcome {
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(rec, reg, from, key, to, true)
        else {
            panic!("the move starts");
        };
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        moves::hand_off_ack(rec, reg, from, &ack)
    }

    /// The reasons of every `window:move-aborted` sent.
    pub fn aborts(rec: &Rec) -> Vec<String> {
        Iterator::collect(rec.fx.borrow().iter().filter_map(|f| match f {
            Fx::Event(_, event, payload) if event == moves::MOVE_ABORTED_EVENT => {
                Some(payload["reason"].as_str().unwrap().to_owned())
            }
            _ => None,
        }))
    }

    /// The seqs of the active section's `returning`, in order.
    pub fn seqs(file: &Value, principal: &str) -> Vec<u64> {
        file["profiles"][principal]["returning"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|e| e["seq"].as_u64().unwrap())
            .collect()
    }

    /// Every item held by an entry or under `returning` in `principal`'s section.
    pub fn everywhere(file: &Value, principal: &str) -> Vec<ItemKey> {
        let mut all: Vec<ItemKey> = held(file, principal).into_values().flatten().collect();
        all.extend(returning(file, principal));
        all
    }

    pub const POINTS: [KillPoint; 4] = [
        KillPoint::BeforeBak,
        KillPoint::AfterBak,
        KillPoint::BeforeMain,
        KillPoint::AfterRename,
    ];

    /// The profiles as the next boot reads them: from the main file, or from `.bak` when it
    /// does not parse.
    pub fn recovered(sink: &Fake) -> Value {
        serde_json::to_value(read_windows_file(sink.dir.path()).0).unwrap()["profiles"].clone()
    }

    /// Checks that a write killed at `point` leaves one file that reads (the main file, or the
    /// `.bak`), holding the profiles as they were before the write or as it left them.
    pub fn one_file_reads(sink: &Fake, point: KillPoint, before: &Value, after: &Value) {
        let (_, source) = read_windows_file(sink.dir.path());
        assert!(
            matches!(source, ReadSource::Main | ReadSource::Bak),
            "{point:?}: one file reads, not {source:?}"
        );
        let now = recovered(sink);
        assert!(
            now == *before || now == *after,
            "{point:?}: the file holds the state before or after the write, not {now}"
        );
    }

    /// Runs `act` over a fresh `setup` once to its end, then once killed at each point: each
    /// killed run leaves one file that reads, with the state before or after `act`, and is
    /// handed to `check` with `setup`'s registry dropped, as after the crash.
    pub fn kill_rows<T>(
        setup: impl Fn() -> (Arc<Fake>, T),
        act: impl Fn(&T),
        check: impl Fn(KillPoint, &Arc<Fake>),
    ) {
        let (sink, t) = setup();
        let before = recovered(&sink);
        act(&t);
        drop(t);
        let after = recovered(&sink);
        assert_ne!(before, after, "the write changes the file");
        for point in POINTS {
            let (sink, t) = setup();
            *sink.kill_at.lock().unwrap() = Some(point);
            act(&t);
            drop(t);
            one_file_reads(&sink, point, &before, &after);
            check(point, &sink);
        }
    }
}

#[cfg(test)]
mod writer {
    use super::bench::*;
    use super::*;

    fn a_file_with_one_satellite(sink: &Arc<Fake>) {
        sink.put(
            WINDOWS_FILE,
            &file_of(0, serde_json::json!({ "A": section(&[("pane-1", Some("lay-1"), &[tab("a.md")])], &[]) })),
        );
    }

    #[test]
    fn the_quit_write_holds_satellites_only_with_an_opaque_layout_ref_and_null_bounds() {
        let sink = Fake::new("A");
        let (reg, _) = reg(&sink, &[("pane-1", Some("layout:42"), &[tab("a.md")])]);
        quit_write(&reg);
        let file = sink.file();
        assert_eq!(file["schemaVersion"], SCHEMA_VERSION);
        let windows = file["profiles"]["A"]["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 1, "no main entry: {windows:?}");
        let entry = windows[0].as_object().unwrap();
        assert_eq!(entry["label"], "pane-1");
        assert_eq!(entry["kind"], "satellite");
        assert_eq!(entry["layoutRef"], "layout:42");
        assert_eq!(entry["bounds"], Value::Null);
        assert_eq!(entry["items"], serde_json::json!([tab("a.md")]));
        let fields: BTreeSet<&str> = entry.keys().map(String::as_str).collect();
        assert_eq!(
            fields,
            BTreeSet::from(["label", "kind", "layoutRef", "items", "bounds", "shell"]),
            "no Layout fields"
        );
    }

    #[test]
    fn bak_is_written_from_a_current_file_that_parsed() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        let before = sink.bytes(WINDOWS_FILE).unwrap();
        let (reg, _) = reg(&sink, &[]);
        boot(&Rec::default(), &reg, false);
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(before));
    }

    #[test]
    fn an_unreadable_windows_json_never_overwrites_bak() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        let good = sink.bytes(WINDOWS_FILE).unwrap();
        sink.put_raw(WINDOWS_BAK, &good);
        sink.put_raw(WINDOWS_FILE, b"{ not json");
        let (reg, _) = reg(&sink, &[("pane-2", None, &[tab("b.md")])]);
        quit_write(&reg);
        assert_eq!(
            sink.bytes(WINDOWS_BAK),
            Some(good.clone()),
            ".bak kept byte for byte"
        );
        boot(&Rec::default(), &reg, false);
        assert_eq!(
            sink.bytes(WINDOWS_BAK),
            Some(good),
            "the boot recovery keeps it too"
        );
        assert!(parse(&sink.bytes(WINDOWS_FILE).unwrap()).is_ok());
    }

    /// Two profiles on disk after a clean boot under A, with `.bak` holding the same.
    fn booted_with_two_profiles() -> (Arc<Fake>, WindowRegistry, Vec<u8>) {
        let sink = Fake::new("A");
        let b = section(&[("pane-b", None, &[tab("b.md")])], &[]);
        sink.put(
            WINDOWS_FILE,
            &file_of(0, serde_json::json!({ "A": section(&[], &[]), "B": b })),
        );
        let good = sink.bytes(WINDOWS_FILE).unwrap();
        sink.put_raw(WINDOWS_BAK, &good);
        let (reg, _, _) = launch(&sink);
        assert_eq!(
            sink.write_count(),
            0,
            "a clean boot with nothing to return writes nothing"
        );
        (sink, reg, good)
    }

    fn a_mid_session_write(reg: &WindowRegistry) -> io::Result<()> {
        write_section(&mut reg.locked(), &Principal::from("A"), |section| {
            section
                .windows
                .push(Slot::Raw(serde_json::json!({ "label": "pane-x" })));
            true
        })
        .map(|_| ())
    }

    #[test]
    fn a_mid_session_read_error_aborts_the_write() {
        let (sink, reg, good) = booted_with_two_profiles();
        std::fs::remove_file(sink.path(WINDOWS_FILE)).unwrap();
        std::fs::create_dir(sink.path(WINDOWS_FILE)).unwrap();
        assert!(a_mid_session_write(&reg).is_err());
        assert_eq!(sink.write_count(), 0);
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(good));
    }

    #[test]
    fn a_read_error_at_boot_leaves_the_file_and_bak_alone() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        let good = sink.bytes(WINDOWS_FILE).unwrap();
        sink.put_raw(WINDOWS_BAK, &good);
        std::fs::remove_file(sink.path(WINDOWS_FILE)).unwrap();
        std::fs::create_dir(sink.path(WINDOWS_FILE)).unwrap();
        let (booted, rec, applied) = launch(&sink);
        assert!(boot_sent(&rec).is_empty());
        assert_eq!(applied.notices, vec![READ_ERROR_NOTICE.to_owned()]);
        assert_eq!(sink.write_count(), 0, "an I/O error is not corruption");
        assert!(
            sink.path(WINDOWS_FILE).is_dir(),
            "the main file is left as it is"
        );
        quit_write(&booted);
        assert_eq!(sink.write_count(), 0);
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(good));
    }

    #[test]
    fn a_read_error_on_bak_behind_a_bad_main_leaves_both_alone() {
        // The main file does not parse, or is missing, and `.bak` fails to read: recovering to
        // an empty file would let the next write copy it over the good `.bak`.
        for main in [Some(&b"{ not json"[..]), None] {
            let sink = Fake::new("A");
            a_file_with_one_satellite(&sink);
            match main {
                Some(bytes) => sink.put_raw(WINDOWS_FILE, bytes),
                None => std::fs::remove_file(sink.path(WINDOWS_FILE)).unwrap(),
            }
            std::fs::create_dir(sink.path(WINDOWS_BAK)).unwrap();
            let (booted, rec, applied) = launch(&sink);
            assert!(boot_sent(&rec).is_empty());
            assert_eq!(applied.notices, vec![READ_ERROR_NOTICE.to_owned()]);
            assert_eq!(
                sink.write_count(),
                0,
                "an I/O error on .bak is not a lost .bak"
            );
            assert_eq!(sink.bytes(WINDOWS_FILE).as_deref(), main);
            quit_write(&booted);
            assert_eq!(sink.write_count(), 0);
            assert!(sink.path(WINDOWS_BAK).is_dir(), ".bak is left as it is");
        }
    }

    #[test]
    fn a_mid_session_bad_parse_aborts_the_write() {
        let (sink, reg, good) = booted_with_two_profiles();
        sink.put_raw(WINDOWS_FILE, b"{ not json");
        assert!(a_mid_session_write(&reg).is_err());
        assert_eq!(sink.write_count(), 0);
        assert_eq!(sink.bytes(WINDOWS_FILE), Some(b"{ not json".to_vec()));
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(good));
    }

    #[test]
    fn a_mid_session_bak_only_aborts_the_write_and_the_next_boot_recovers() {
        let (sink, reg, good) = booted_with_two_profiles();
        std::fs::remove_file(sink.path(WINDOWS_FILE)).unwrap();
        assert!(a_mid_session_write(&reg).is_err());
        assert_eq!(sink.write_count(), 0);
        assert_eq!(
            sink.bytes(WINDOWS_FILE),
            None,
            "no empty file replaces the lost one"
        );
        let next = sink.reboot("A");
        let (_, _, applied) = launch(&next);
        assert_eq!(applied.notices, vec![BAK_NOTICE.to_owned()]);
        assert_eq!(
            next.file()["profiles"]["B"],
            serde_json::from_slice::<Value>(&good).unwrap()["profiles"]["B"]
        );
    }

    #[test]
    fn a_recovery_followed_by_a_failed_write_keeps_bak_byte_for_byte() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        let good = sink.bytes(WINDOWS_FILE).unwrap();
        sink.put_raw(WINDOWS_BAK, &good);
        sink.put_raw(WINDOWS_FILE, b"[]");
        *sink.fail_writes.lock().unwrap() = true;
        let (reg, rec, _) = launch(&sink);
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(good));
        assert_eq!(sink.bytes(WINDOWS_FILE), Some(b"[]".to_vec()));
        drop((reg, rec));
    }

    #[test]
    fn the_quit_write_killed_at_each_point_leaves_one_readable_file_and_the_items_return_once() {
        for point in [
            KillPoint::BeforeBak,
            KillPoint::AfterBak,
            KillPoint::BeforeMain,
            KillPoint::AfterRename,
        ] {
            let sink = Fake::new("A");
            a_file_with_one_satellite(&sink);
            {
                let (reg, _, _) = launch(&sink);
                *sink.kill_at.lock().unwrap() = Some(point);
                // A satellite opened this session, with a fresh item.
                let rec = Rec::default();
                reg.add_satellite(&rec, "pane-2").unwrap();
                reg.reassign_item(&rec, &tab("b.md"), "pane-2").unwrap();
                quit_write(&reg);
            }
            let main_ok = sink.bytes(WINDOWS_FILE).is_some_and(|b| parse(&b).is_ok());
            let bak_ok = sink.bytes(WINDOWS_BAK).is_some_and(|b| parse(&b).is_ok());
            assert!(main_ok || bak_ok, "{point:?}: one file reads");
            let sink = sink.reboot("A");
            let (_, rec, _) = launch(&sink);
            let sent = boot_sent(&rec);
            let a = Iterator::filter(sent.iter(), |k| **k == tab("a.md")).count();
            assert_eq!(a, 1, "{point:?}: the old item returns once: {sent:?}");
            let b = Iterator::filter(sent.iter(), |k| **k == tab("b.md")).count();
            let expected = usize::from(point == KillPoint::AfterRename);
            assert_eq!(
                b, expected,
                "{point:?}: the new write landed or did not: {sent:?}"
            );
        }
    }

    #[test]
    fn a_kill_between_stage_and_rename_leaves_the_old_file_and_a_tmp_that_boot_sweeps() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        let before = sink.bytes(WINDOWS_FILE).unwrap();
        *sink.stage_then_die.lock().unwrap() = true;
        let (reg, _) = reg(&sink, &[]);
        boot(&Rec::default(), &reg, false);
        assert_eq!(
            sink.bytes(WINDOWS_FILE),
            Some(before),
            "the rename never ran"
        );
        assert_eq!(sink.tmps(), 1, "the staged tmp is left");
        drop(reg);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
        assert_eq!(sink.tmps(), 0, "boot swept it");
    }

    #[test]
    fn a_leftover_tmp_neither_blocks_a_write_nor_is_read() {
        let sink = Fake::new("A");
        sink.put(
            "windows.json.tmp.0000000000000001",
            &file_of(
                0,
                serde_json::json!({ "A": section(&[("pane-9", None, &[tab("ghost.md")])], &[]) }),
            ),
        );
        let (reg, _) = reg(&sink, &[("pane-1", None, &[tab("a.md")])]);
        quit_write(&reg);
        assert_eq!(
            held(&sink.file(), "A"),
            BTreeMap::from([("pane-1".to_owned(), vec![tab("a.md")])])
        );
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(
            boot_sent(&rec),
            vec![tab("a.md")],
            "the tmp's item is never read"
        );
        assert!(sink.bytes("windows.json.tmp.0000000000000001").is_none());
    }

    #[test]
    fn boot_return_killed_before_its_write_returns_the_entries_at_the_next_boot() {
        for point in [
            KillPoint::BeforeBak,
            KillPoint::AfterBak,
            KillPoint::BeforeMain,
        ] {
            let sink = Fake::new("A");
            a_file_with_one_satellite(&sink);
            *sink.kill_at.lock().unwrap() = Some(point);
            let (reg, _) = reg(&sink, &[]);
            boot(&Rec::default(), &reg, false);
            let file = sink.file();
            assert_eq!(
                held(&file, "A")["pane-1"],
                vec![tab("a.md")],
                "{point:?}: entry intact"
            );
            assert!(returning(&file, "A").is_empty());
            let sink = sink.reboot("A");
            let (_, rec, _) = launch(&sink);
            assert_eq!(boot_sent(&rec), vec![tab("a.md")], "{point:?}");
        }
    }

    #[test]
    fn boot_return_after_its_write_moves_the_items_under_returning_and_re_sends_once() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        *sink.kill_at.lock().unwrap() = Some(KillPoint::AfterRename);
        let (reg, _) = reg(&sink, &[]);
        boot(&Rec::default(), &reg, false);
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![tab("a.md")]);
        assert_eq!(held(&file, "A")["pane-1"], Vec::<ItemKey>::new());
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
        assert_eq!(
            returning(&sink.file(), "A"),
            vec![tab("a.md")],
            "no second entry"
        );
    }

    #[test]
    fn an_injected_write_error_at_boot_still_sends_nothing_twice_and_loses_nothing() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        *sink.fail_writes.lock().unwrap() = true;
        let (_, rec, _) = launch(&sink);
        assert!(
            boot_sent(&rec).is_empty(),
            "nothing journaled, nothing sent"
        );
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
    }

    #[test]
    fn write_section_touches_only_its_section() {
        let sink = Fake::new("A");
        let other = section(
            &[("pane-7", Some("lay-7"), &[tab("b.md")])],
            &[(3, tab("c.md"))],
        );
        sink.put(
            WINDOWS_FILE,
            &file_of(3, serde_json::json!({ "B": other.clone() })),
        );
        let (reg, _) = reg(&sink, &[]);
        assert!(
            write_section(&mut reg.locked(), &Principal::from("A"), |s| {
                s.extras.insert("note".into(), Value::from("x"));
                true
            })
            .unwrap()
        );
        let file = sink.file();
        assert_eq!(file["profiles"]["B"], other);
        assert_eq!(file["profiles"]["A"]["note"], "x");
        assert_eq!(file["journalSeq"], 3);
    }

    #[test]
    fn an_unchanged_write_touches_no_file() {
        let sink = Fake::new("A");
        let (reg, _) = reg(&sink, &[("pane-1", None, &[tab("a.md")])]);
        quit_write(&reg);
        let n = sink.write_count();
        quit_write(&reg);
        assert_eq!(sink.write_count(), n);
    }
    // ── The journal: the move write, returns, drops, rekeys and the confirm ──

    /// `windows.json` as it is on disk, or `None` when it does not parse.
    fn on_disk(sink: &Fake) -> Option<Value> {
        sink.bytes(WINDOWS_FILE)
            .filter(|b| parse(b).is_ok())
            .map(|b| serde_json::from_slice(&b).unwrap())
    }

    /// A host that reads the file each time a slice is sent, so a row can see what was on disk
    /// when ownership changed.
    struct Spy {
        rec: Rec,
        sink: Arc<Fake>,
        at_slice: std::cell::RefCell<Vec<(String, Option<Value>)>>,
    }

    impl crate::windows::registry::WindowHost for Spy {
        fn send_slice(&self, slice: &crate::windows::registry::WindowSlice) {
            self.at_slice
                .borrow_mut()
                .push((slice.label.clone(), on_disk(&self.sink)));
            crate::windows::registry::WindowHost::send_slice(&self.rec, slice);
        }

        fn focus(&self, label: &str) {
            crate::windows::registry::WindowHost::focus(&self.rec, label);
        }
    }

    impl MoveHost for Spy {
        fn send_event(&self, label: &str, event: &str, payload: Value) {
            MoveHost::send_event(&self.rec, label, event, payload);
        }

        fn window_exists(&self, label: &str) -> bool {
            MoveHost::window_exists(&self.rec, label)
        }

        fn create_window(
            &self,
            label: &str,
            placed: &crate::windows::placement::Placed,
        ) -> Result<(), String> {
            MoveHost::create_window(&self.rec, label, placed)
        }

        fn destroy_window(&self, label: &str) {
            MoveHost::destroy_window(&self.rec, label);
        }

        fn schedule(&self, ms: u64, timer: moves::MoveTimer) {
            MoveHost::schedule(&self.rec, ms, timer);
        }
    }

    #[test]
    fn commit_writes_before_transfer() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[])]);
        let a = tab("a.md");
        let spy = Spy {
            rec: Rec::default(),
            sink: Arc::clone(&sink),
            at_slice: Default::default(),
        };
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&spy, &reg, MAIN_LABEL, &a, "pane-1", true)
        else {
            panic!("the move starts");
        };
        spy.at_slice.borrow_mut().clear();
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&spy, &reg, MAIN_LABEL, &ack),
            moves::AckOutcome::Committed
        );
        let seen = spy.at_slice.borrow();
        assert!(!seen.is_empty(), "the transfer sends slices");
        for (label, file) in seen.iter() {
            let file = file.as_ref().expect("the file reads");
            assert_eq!(
                held(file, "A")["pane-1"],
                vec![a.clone()],
                "the item was in its target on disk before {label}'s slice (and its mount)"
            );
        }
        assert_eq!(reg.owner(&a), "pane-1");
    }

    #[test]
    fn a_move_into_main_journals_the_next_seq_and_puts_it_on_the_event() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let before = sink.file()["journalSeq"].as_u64().unwrap();
        assert_eq!(
            commit(&rec, &reg, "pane-1", &a, MAIN_LABEL),
            moves::AckOutcome::Committed
        );
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![a.clone()]);
        assert_eq!(seqs(&file, "A"), vec![before + 1]);
        assert_eq!(file["journalSeq"], before + 1);
        assert_eq!(held(&file, "A")["pane-1"], Vec::<ItemKey>::new());
        assert_eq!(
            rec.returned(),
            vec![serde_json::json!({ "items": [a], "reason": "move", "seqs": [before + 1] })]
        );
    }

    #[test]
    fn a_move_into_main_over_an_outstanding_entry_replaces_seq_7_with_seq_8() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        sink.put(
            WINDOWS_FILE,
            &file_of(
                7,
                serde_json::json!({ "A": section(&[("pane-1", None, &[])], &[(7, a.clone())]) }),
            ),
        );
        let (reg, rec) = reg(&sink, &[("pane-1", None, &[])]);
        // `main` holds the item, not yet confirmed; it moves out and back in.
        assert_eq!(
            commit(&rec, &reg, MAIN_LABEL, &a, "pane-1"),
            moves::AckOutcome::Committed
        );
        assert!(
            returning(&sink.file(), "A").is_empty(),
            "a move out clears its entry"
        );
        assert_eq!(
            commit(&rec, &reg, "pane-1", &a, MAIN_LABEL),
            moves::AckOutcome::Committed
        );
        let file = sink.file();
        assert_eq!(seqs(&file, "A"), vec![8], "one entry, seq 8 over 7");
        assert_eq!(rec.returned()[0]["seqs"], serde_json::json!([8]));
    }

    #[test]
    fn return_then_move_out_then_crash_holds_the_item_once() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(
            &sink,
            &[("pane-1", None, &[a.clone()]), ("pane-2", None, &[])],
        );
        returns::return_by_kind(&rec, &reg, &[a.clone()], ReturnReason::Close);
        assert_eq!(returning(&sink.file(), "A"), vec![a.clone()]);
        assert_eq!(
            commit(&rec, &reg, MAIN_LABEL, &a, "pane-2"),
            moves::AckOutcome::Committed
        );
        let file = sink.file();
        assert_eq!(everywhere(&file, "A"), vec![a.clone()], "held once");
        assert_eq!(held(&file, "A")["pane-2"], vec![a.clone()]);
        drop(reg);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a]);
    }

    #[test]
    fn an_injected_write_error_aborts_the_move_and_the_source_keeps_the_item() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[])]);
        let before = sink.bytes(WINDOWS_FILE);
        *sink.fail_writes.lock().unwrap() = true;
        rec.clear();
        assert_eq!(
            commit(&rec, &reg, MAIN_LABEL, &a, "pane-1"),
            moves::AckOutcome::Aborted
        );
        assert_eq!(aborts(&rec), vec![moves::reason::PERSIST_FAILED.to_owned()]);
        assert_eq!(reg.owner(&a), MAIN_LABEL, "ownership never changed");
        assert_eq!(sink.bytes(WINDOWS_FILE), before);
    }

    #[test]
    fn commit_restores_section_when_reassign_fails() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[])]);
        let before = sink.file();
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&rec, &reg, MAIN_LABEL, &a, "pane-1", true)
        else {
            panic!("the move starts");
        };
        Locked::fail_next_reassign(&mut reg.locked());
        let written = sink.write_count();
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, MAIN_LABEL, &ack),
            moves::AckOutcome::Aborted
        );
        assert_eq!(
            sink.write_count(),
            written + 4,
            "the move write, then the restore: each its .bak and the file"
        );
        let after = sink.file();
        assert_eq!(
            after["profiles"], before["profiles"],
            "the pre-move section is back"
        );
        assert_eq!(aborts(&rec), vec![moves::reason::GONE.to_owned()]);
        assert_eq!(reg.owner(&a), MAIN_LABEL);
    }

    #[test]
    fn no_principal_aborts_the_move_as_persist_failed() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[])]);
        *sink.principal.lock().unwrap() = None;
        let n = sink.write_count();
        assert_eq!(
            commit(&rec, &reg, MAIN_LABEL, &a, "pane-1"),
            moves::AckOutcome::Aborted
        );
        assert_eq!(aborts(&rec), vec![moves::reason::PERSIST_FAILED.to_owned()]);
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        assert_eq!(sink.write_count(), n);
    }

    #[test]
    fn a_kill_after_the_commit_write_and_before_the_transfer_leaves_the_item_in_the_target_once() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[])]);
        *sink.kill_at.lock().unwrap() = Some(KillPoint::AfterRename);
        commit(&rec, &reg, MAIN_LABEL, &a, "pane-1");
        drop(reg);
        let file = sink.file();
        assert_eq!(everywhere(&file, "A"), vec![a.clone()]);
        assert_eq!(held(&file, "A")["pane-1"], vec![a.clone()]);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a]);
    }

    #[test]
    fn a_close_return_killed_after_its_journal_is_re_sent_once_after_reboot() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        *sink.kill_at.lock().unwrap() = Some(KillPoint::AfterRename);
        returns::return_by_kind(&rec, &reg, &[a.clone()], ReturnReason::Close);
        drop(reg);
        assert_eq!(returning(&sink.file(), "A"), vec![a.clone()]);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a.clone()], "re-sent once");
        assert_eq!(returning(&sink.file(), "A"), vec![a], "one entry");
    }

    #[test]
    fn a_close_confirmed_then_a_crash_is_not_returned_and_its_entry_is_gone() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        {
            let mut locked = reg.locked();
            returns::return_by_kind_locked(&rec, &mut locked, &[a.clone()], ReturnReason::Close);
            Locked::remove_empty_satellite(&mut locked, "pane-1").unwrap();
        }
        let seq = rec.returned()[0]["seqs"][0].as_u64().expect("journaled");
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[seq]).unwrap());
        drop(reg);
        let file = sink.file();
        assert!(everywhere(&file, "A").is_empty(), "{file}");
        assert!(
            !held(&file, "A").contains_key("pane-1"),
            "the entry is gone"
        );
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert!(boot_sent(&rec).is_empty());
    }

    #[test]
    fn crash_and_profile_switch_write_returning_in_the_active_section_and_boot_writes_none() {
        for reason in [ReturnReason::Crash, ReturnReason::ProfileSwitch] {
            let sink = Fake::new("A");
            let a = tab("a.md");
            let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
            returns::return_by_kind(&rec, &reg, &[a.clone()], reason);
            let file = sink.file();
            assert_eq!(returning(&file, "A"), vec![a.clone()], "{reason:?}");
            assert_eq!(
                held(&file, "A")["pane-1"],
                Vec::<ItemKey>::new(),
                "{reason:?}"
            );
        }
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let n = sink.write_count();
        returns::return_by_kind(&rec, &reg, &[a], ReturnReason::Boot);
        assert_eq!(sink.write_count(), n, "a boot return is never re-journaled");
    }

    #[test]
    fn remove_satellite_drops_the_entry() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(
            &sink,
            &[("pane-1", None, &[a.clone()]), ("pane-2", None, &[])],
        );
        {
            let mut locked = reg.locked();
            returns::return_by_kind_locked(&rec, &mut locked, &[a.clone()], ReturnReason::Close);
            Locked::remove_empty_satellite(&mut locked, "pane-1").unwrap();
            Locked::remove_empty_satellite(&mut locked, "pane-2").unwrap();
        }
        let file = sink.file();
        assert_eq!(held(&file, "A"), BTreeMap::new(), "both entries went");
        assert_eq!(returning(&file, "A"), vec![a]);
    }

    #[test]
    fn an_injected_write_error_on_a_return_still_returns_the_item() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        *sink.fail_writes.lock().unwrap() = true;
        returns::return_by_kind(&rec, &reg, &[a.clone()], ReturnReason::Close);
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        assert_eq!(
            rec.returned(),
            vec![serde_json::json!({ "items": [a], "reason": "close", "seqs": [null] })]
        );
    }

    #[test]
    fn a_return_journaled_while_a_flush_is_in_flight_survives_its_confirm_and_a_crash() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                1,
                serde_json::json!({ "A": section(&[("pane-1", None, &[b.clone()])], &[(1, a.clone())]) }),
            ),
        );
        let (reg, rec) = reg(&sink, &[("pane-1", None, &[b.clone()])]);
        // `main` opened `a` and a flush captured seq 1; `b` returns before the flush confirms.
        returns::return_by_kind(&rec, &reg, &[b.clone()], ReturnReason::Close);
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[1]).unwrap());
        drop(reg);
        assert_eq!(returning(&sink.file(), "A"), vec![b.clone()]);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![b], "re-sent once");
    }

    #[test]
    fn give_up_satellite_journals_a_crash_return() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        assert!(crate::renderer_watchdog::give_up_satellite(
            &rec, &reg, "pane-1"
        ));
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![a.clone()]);
        assert!(!held(&file, "A").contains_key("pane-1"));
        let sent = rec.returned();
        assert_eq!(sent[0]["reason"], "crash");
        assert_eq!(sent[0]["seqs"], serde_json::json!(seqs(&file, "A")));
    }

    #[test]
    fn failed_journal_then_drop_entry_keeps_items() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        {
            let mut locked = reg.locked();
            *sink.fail_writes.lock().unwrap() = true;
            returns::return_by_kind_locked(&rec, &mut locked, &[a.clone()], ReturnReason::Crash);
            *sink.fail_writes.lock().unwrap() = false;
            Locked::remove_empty_satellite(&mut locked, "pane-1").unwrap();
        }
        drop(reg);
        let file = sink.file();
        assert_eq!(
            held(&file, "A")["pane-1"],
            vec![a.clone()],
            "the entry keeps it"
        );
        assert!(returning(&file, "A").is_empty());
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a], "boot returns it once");
    }

    #[test]
    fn drop_entry_keeps_a_key_held_nowhere_else_and_drops_one_held_elsewhere() {
        let sink = Fake::new("A");
        let (a, b, c) = (tab("a.md"), tab("b.md"), tab("c.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                1,
                serde_json::json!({ "A": section(
                    &[("pane-1", None, &[a.clone(), b.clone(), c.clone()])],
                    &[(1, a.clone())],
                ) }),
            ),
        );
        let (reg, _) = reg(
            &sink,
            &[("pane-1", None, &[]), ("pane-2", None, &[b.clone()])],
        );
        assert!(drop_entry(&mut reg.locked(), "pane-1").unwrap());
        assert_eq!(
            held(&sink.file(), "A")["pane-1"],
            vec![c],
            "only c is held nowhere else"
        );
        let n = sink.write_count();
        assert!(
            !drop_entry(&mut reg.locked(), "pane-9").unwrap(),
            "no entry, no write"
        );
        assert_eq!(sink.write_count(), n);
    }

    #[test]
    fn drop_entry_no_principal_writes_nothing() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[])]);
        *sink.principal.lock().unwrap() = None;
        let n = sink.write_count();
        assert!(!drop_entry(&mut reg.locked(), "pane-1").unwrap());
        assert_eq!(sink.write_count(), n);
    }

    #[test]
    fn drop_entry_killed_at_each_point_returns_each_item_once() {
        let (a, b) = (tab("a.md"), tab("b.md"));
        kill_rows(
            || {
                let sink = Fake::new("A");
                sink.put(
                    WINDOWS_FILE,
                    &file_of(
                        1,
                        serde_json::json!({ "A": section(
                            &[("pane-1", None, &[a.clone(), b.clone()])],
                            &[(1, a.clone())],
                        ) }),
                    ),
                );
                let made = reg(&sink, &[("pane-1", None, &[])]);
                (sink, made)
            },
            |(reg, _): &(WindowRegistry, Rec)| {
                let _ = drop_entry(&mut reg.locked(), "pane-1");
            },
            |point, sink| {
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                let mut sent = boot_sent(&rec);
                <[ItemKey]>::sort(&mut sent);
                assert_eq!(sent, vec![a.clone(), b.clone()], "{point:?}: each once");
            },
        );
    }

    #[test]
    fn undo_move_write_killed_at_each_point_holds_the_item_once() {
        let a = tab("a.md");
        kill_rows(
            || {
                let sink = Fake::new("A");
                let (reg, _) = live(
                    &sink,
                    &[("pane-1", None, &[a.clone()]), ("pane-2", None, &[])],
                );
                let write = move_write(&mut reg.locked(), &a, "pane-2").unwrap();
                (sink, (reg, std::cell::RefCell::new(Some(write))))
            },
            |(reg, write): &(WindowRegistry, std::cell::RefCell<Option<MoveWrite>>)| {
                let write = std::cell::RefCell::borrow_mut(write).take().unwrap();
                let _ = undo_move_write(&mut reg.locked(), write);
            },
            |point, sink| {
                let file = sink.file();
                let label = if point == KillPoint::AfterRename {
                    "pane-1"
                } else {
                    "pane-2"
                };
                assert_eq!(held(&file, "A")[label], vec![a.clone()], "{point:?}");
                assert_eq!(everywhere(&file, "A"), vec![a.clone()], "{point:?}: once");
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                assert_eq!(boot_sent(&rec), vec![a.clone()], "{point:?}");
            },
        );
    }

    #[test]
    fn a_move_into_a_window_with_no_entry_writes_its_entry() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = reg(&sink, &[("pane-1", Some("lay-1"), &[])]);
        assert!(
            // `set_layout` writes the entry; it holds no item yet.
            on_disk(&sink).map_or(true, |f| held(&f, "A")
                .get("pane-1")
                .map_or(true, Vec::is_empty)),
            "no item yet"
        );
        assert_eq!(
            commit(&rec, &reg, MAIN_LABEL, &a, "pane-1"),
            moves::AckOutcome::Committed
        );
        let file = sink.file();
        let entries = file["profiles"]["A"]["windows"].as_array().unwrap();
        assert_eq!(entries.len(), 1, "{file}");
        assert_eq!(entries[0]["label"], "pane-1");
        assert_eq!(entries[0]["kind"], SATELLITE_KIND);
        assert_eq!(entries[0]["layoutRef"], "lay-1");
        assert_eq!(held(&file, "A")["pane-1"], vec![a.clone()]);
        drop(reg);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a]);
    }

    #[test]
    fn a_move_with_no_data_dir_persists_nothing_and_commits() {
        let sink = Fake::new("A");
        *sink.no_dir.lock().unwrap() = true;
        let a = tab("a.md");
        let (reg, rec) = reg(
            &sink,
            &[("pane-1", None, &[a.clone()]), ("pane-2", None, &[])],
        );
        assert_eq!(
            commit(&rec, &reg, "pane-1", &a, "pane-2"),
            moves::AckOutcome::Committed
        );
        assert_eq!(reg.owner(&a), "pane-2");
        assert_eq!(sink.write_count(), 0);
        assert!(sink.bytes(WINDOWS_FILE).is_none(), "no file");
    }

    #[test]
    fn a_file_without_journal_seq_hands_out_a_seq_past_its_entries() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        let mut file = file_of(
            0,
            serde_json::json!({ "A": section(&[("pane-1", None, &[a.clone()])], &[(5, b.clone())]) }),
        );
        Map::remove(file.as_object_mut().unwrap(), "journalSeq");
        sink.put(WINDOWS_FILE, &file);
        let (reg, rec) = reg(&sink, &[("pane-1", None, &[a.clone()])]);
        commit(&rec, &reg, "pane-1", &a, MAIN_LABEL);
        assert_eq!(seqs(&sink.file(), "A"), vec![5, 6]);
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[6]).unwrap());
        assert_eq!(returning(&sink.file(), "A"), vec![b], "b's entry stays");
    }

    #[test]
    fn a_journal_with_no_seq_left_aborts_a_move_into_main_and_writes_nothing() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        sink.put(
            WINDOWS_FILE,
            &file_of(
                MAX_SEQ,
                serde_json::json!({ "A": section(&[("pane-1", None, &[a.clone()])], &[]) }),
            ),
        );
        let (reg, rec) = reg(&sink, &[("pane-1", None, &[a.clone()])]);
        let n = sink.write_count();
        assert_eq!(
            commit(&rec, &reg, "pane-1", &a, MAIN_LABEL),
            moves::AckOutcome::Aborted
        );
        assert_eq!(aborts(&rec), vec![moves::reason::PERSIST_FAILED.to_owned()]);
        assert_eq!(reg.owner(&a), "pane-1");
        assert_eq!(sink.write_count(), n);
    }

    #[test]
    fn a_seq_main_cant_read_exactly_is_renumbered_when_read() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                2,
                serde_json::json!({ "A": section(&[], &[(u64::MAX, a.clone()), (MAX_SEQ + 1, b.clone())]) }),
            ),
        );
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a, b]);
        assert_eq!(rec.returned()[0]["seqs"], serde_json::json!([3, 4]));
    }

    #[test]
    fn an_unparsed_entrys_seq_counts_toward_the_next_seq() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let mut file = file_of(
            0,
            serde_json::json!({ "A": section(&[("pane-1", None, &[a.clone()])], &[]) }),
        );
        let returning = file["profiles"]["A"]["returning"].as_array_mut().unwrap();
        Vec::push(returning, serde_json::json!({ "seq": 7, "key": 42 }));
        sink.put(WINDOWS_FILE, &file);
        let (reg, rec) = reg(&sink, &[("pane-1", None, &[a.clone()])]);
        commit(&rec, &reg, "pane-1", &a, MAIN_LABEL);
        assert_eq!(seqs(&sink.file(), "A"), vec![7, 8]);
    }

    #[test]
    fn returning_entries_names_each_seq_with_its_key_and_writes_nothing() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        let mut file = file_of(
            6,
            serde_json::json!({
                "A": section(&[], &[(5, a.clone()), (6, b.clone())]),
                "B": section(&[], &[(4, tab("c.md"))]),
            }),
        );
        let returning = file["profiles"]["A"]["returning"].as_array_mut().unwrap();
        Vec::push(returning, serde_json::json!({ "seq": 2, "key": 42 }));
        sink.put(WINDOWS_FILE, &file);
        let (reg, _) = reg(&sink, &[]);
        let n = sink.write_count();
        assert_eq!(
            returning_entries(&reg),
            vec![Owed { seq: 5, key: a }, Owed { seq: 6, key: b }],
            "the active section's parsed entries only"
        );
        assert_eq!(sink.write_count(), n);
        *sink.principal.lock().unwrap() = None;
        assert!(Vec::is_empty(&returning_entries(&reg)));
    }

    #[test]
    fn a_seq_two_profiles_share_is_kept_in_both_and_a_write_leaves_the_other_unchanged() {
        let sink = Fake::new("A");
        let (a, b, c) = (tab("a.md"), tab("b.md"), tab("c.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                4,
                serde_json::json!({
                    "A": section(&[], &[(4, a.clone()), (4, b.clone())]),
                    "B": section(&[], &[(4, c.clone())]),
                }),
            ),
        );
        let other = sink.file()["profiles"]["B"].clone();
        let (reg, rec, _) = launch(&sink);
        assert_eq!(
            rec.returned()[0]["seqs"],
            serde_json::json!([4, 5]),
            "A's duplicate only"
        );
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[4]).unwrap());
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![b]);
        assert_eq!(seqs(&file, "A"), vec![5]);
        assert_eq!(file["profiles"]["B"], other, "B's section is unchanged");
    }

    #[test]
    fn duplicate_seqs_are_renumbered_when_read() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                3,
                serde_json::json!({ "A": section(&[], &[(3, a.clone()), (3, b.clone())]) }),
            ),
        );
        let (reg, rec, _) = launch(&sink);
        assert_eq!(rec.returned()[0]["seqs"], serde_json::json!([3, 4]));
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[3]).unwrap());
        assert_eq!(
            returning(&sink.file(), "A"),
            vec![b],
            "the second entry stays"
        );
        assert_eq!(seqs(&sink.file(), "A"), vec![4]);
    }

    #[test]
    fn an_item_dropped_through_drop_item_is_deduped_or_gone_at_boot() {
        let a = tab("a.md");
        kill_rows(
            || {
                let sink = Fake::new("A");
                let made = live(&sink, &[("pane-1", None, &[a.clone()])]);
                (sink, made)
            },
            |(reg, _): &(WindowRegistry, Rec)| {
                let _ = drop_item(&mut reg.locked(), &a);
            },
            |point, sink| {
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                let expected = if point == KillPoint::AfterRename {
                    vec![]
                } else {
                    vec![a.clone()]
                };
                assert_eq!(boot_sent(&rec), expected, "{point:?}");
            },
        );
    }

    #[test]
    fn drop_item_takes_the_key_out_of_its_entry_and_returning() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                2,
                serde_json::json!({ "A": section(&[("pane-1", None, &[a.clone()])], &[(2, b.clone())]) }),
            ),
        );
        let (reg, _) = reg(&sink, &[]);
        assert!(drop_item(&mut reg.locked(), &a).unwrap());
        assert!(drop_item(&mut reg.locked(), &b).unwrap());
        assert!(everywhere(&sink.file(), "A").is_empty());
    }

    fn pairs(rekeys: &[(ItemKey, ItemKey)]) -> BTreeMap<ItemKey, ItemKey> {
        rekeys.iter().cloned().collect()
    }

    #[test]
    fn rekey_items_rewrites_window_entries_and_returning_in_one_write() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        let (a2, b2) = (key("tab", "a2.md"), key("tab", "b2.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                2,
                serde_json::json!({ "A": section(&[("pane-1", None, &[a.clone()])], &[(2, b.clone())]) }),
            ),
        );
        let (reg, _) = reg(&sink, &[]);
        let n = sink.write_count();
        assert!(rekey_items(
            &mut reg.locked(),
            &pairs(&[(a, a2.clone()), (b, b2.clone())])
        )
        .unwrap());
        let file = sink.file();
        assert_eq!(held(&file, "A")["pane-1"], vec![a2]);
        assert_eq!(returning(&file, "A"), vec![b2]);
        assert_eq!(seqs(&file, "A"), vec![2], "the seq stays");
        assert_eq!(
            sink.write_count(),
            n + 2,
            "one write: its .bak and the file"
        );
    }

    #[test]
    fn rekey_items_killed_at_each_point_returns_the_old_key_or_the_new_once() {
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        kill_rows(
            || {
                let sink = Fake::new("A");
                let made = live(&sink, &[("pane-1", None, &[a.clone()])]);
                (sink, made)
            },
            |(reg, _): &(WindowRegistry, Rec)| {
                let _ = rekey_items(&mut reg.locked(), &pairs(&[(a.clone(), a2.clone())]));
            },
            |point, sink| {
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                let expected = if point == KillPoint::AfterRename {
                    a2.clone()
                } else {
                    a.clone()
                };
                assert_eq!(boot_sent(&rec), vec![expected], "{point:?}");
            },
        );
    }

    #[test]
    fn a_failed_rekey_write_reports_the_error_and_leaves_the_registry() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        *sink.fail_writes.lock().unwrap() = true;
        assert!(rekey_items(&mut reg.locked(), &pairs(&[(a.clone(), tab("a2.md"))])).is_err());
        assert_eq!(reg.owner(&a), "pane-1");
    }

    #[test]
    fn drop_item_and_rekey_items_with_no_principal_write_nothing() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        *sink.principal.lock().unwrap() = None;
        let n = sink.write_count();
        assert!(!drop_item(&mut reg.locked(), &a).unwrap());
        assert!(!rekey_items(&mut reg.locked(), &pairs(&[(a, tab("a2.md"))])).unwrap());
        assert_eq!(sink.write_count(), n);
    }

    #[test]
    fn confirm_main_flush_clears_only_the_named_seqs_of_the_active_section() {
        let sink = Fake::new("A");
        let (a, b, c) = (tab("a.md"), tab("b.md"), tab("c.md"));
        let other = section(&[], &[(4, c)]);
        sink.put(
            WINDOWS_FILE,
            &file_of(
                5,
                serde_json::json!({
                    "A": section(&[], &[(4, a), (5, b.clone())]),
                    "B": other.clone(),
                }),
            ),
        );
        let (reg, _) = reg(&sink, &[]);
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[4]).unwrap());
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![b]);
        assert_eq!(
            file["profiles"]["B"], other,
            "another profile's section is untouched"
        );
    }

    #[test]
    fn a_confirm_names_its_profile_and_is_refused_once_another_is_active() {
        let sink = Fake::new("B");
        let (a, b) = (tab("a.md"), tab("b.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                4,
                serde_json::json!({
                    "A": section(&[], &[(4, a.clone())]),
                    "B": section(&[], &[(4, b.clone())]),
                }),
            ),
        );
        let (reg, _) = reg(&sink, &[]);
        let n = sink.write_count();
        assert!(
            !main_flush_confirmed(&reg, &Principal::from("A"), &[4]).unwrap(),
            "main applied seq 4 for A, and B is active now"
        );
        assert_eq!(sink.write_count(), n, "nothing written");
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![a]);
        assert_eq!(returning(&file, "B"), vec![b], "B's seq 4 is not A's");
        assert!(main_flush_confirmed(&reg, &Principal::from("B"), &[4]).unwrap());
        assert!(returning(&sink.file(), "B").is_empty());
    }

    #[test]
    fn confirm_main_flush_writes_no_file_when_nothing_cleared() {
        let sink = Fake::new("A");
        sink.put(
            WINDOWS_FILE,
            &file_of(
                4,
                serde_json::json!({ "A": section(&[], &[(4, tab("a.md"))]) }),
            ),
        );
        let (reg, _) = reg(&sink, &[]);
        assert!(!main_flush_confirmed(&reg, &Principal::from("A"), &[9]).unwrap());
        assert!(!main_flush_confirmed(&reg, &Principal::from("A"), &[]).unwrap());
        assert_eq!(sink.write_count(), 0);
    }

    #[test]
    fn confirm_main_flush_with_no_principal_writes_nothing() {
        let sink = Fake::new("A");
        sink.put(
            WINDOWS_FILE,
            &file_of(
                4,
                serde_json::json!({ "A": section(&[], &[(4, tab("a.md"))]) }),
            ),
        );
        let (reg, _) = reg(&sink, &[]);
        *sink.principal.lock().unwrap() = None;
        assert!(!main_flush_confirmed(&reg, &Principal::from("A"), &[4]).unwrap());
        assert_eq!(sink.write_count(), 0);
    }

    #[test]
    fn seq_8_confirmed_while_7_is_pending_then_a_crash_re_sends_7_once() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        sink.put(
            WINDOWS_FILE,
            &file_of(
                8,
                serde_json::json!({ "A": section(&[], &[(7, a.clone()), (8, b)]) }),
            ),
        );
        let (reg, _, _) = launch(&sink);
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[8]).unwrap());
        drop(reg);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a]);
    }

    #[test]
    fn a_second_main_state_applied_after_the_confirm_sends_nothing() {
        let sink = Fake::new("A");
        sink.put(
            WINDOWS_FILE,
            &file_of(
                4,
                serde_json::json!({ "A": section(&[], &[(4, tab("a.md"))]) }),
            ),
        );
        let (reg, rec, _) = launch(&sink);
        assert_eq!(rec.returned()[0]["seqs"], serde_json::json!([4]));
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[4]).unwrap());
        rec.clear();
        main_state_applied(&rec, &reg);
        assert!(rec.returned().is_empty());
    }

    #[test]
    fn every_journal_write_site_killed_at_each_point_leaves_one_readable_file() {
        let a = tab("a.md");
        kill_rows(
            || {
                let sink = Fake::new("A");
                let made = live(&sink, &[("pane-1", None, &[a.clone()])]);
                (sink, made)
            },
            |(reg, rec): &(WindowRegistry, Rec)| {
                returns::return_by_kind(rec, reg, &[a.clone()], ReturnReason::Close);
            },
            |point, sink| {
                let file = on_disk(sink).expect("the main file reads");
                assert_eq!(
                    everywhere(&file, "A"),
                    vec![a.clone()],
                    "{point:?}: held once"
                );
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                assert_eq!(boot_sent(&rec), vec![a.clone()], "{point:?}");
            },
        );
        kill_rows(
            || {
                let sink = Fake::new("A");
                let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
                returns::return_by_kind(&rec, &reg, &[a.clone()], ReturnReason::Close);
                drop(reg);
                let sink = sink.reboot("A");
                let (reg, rec, _) = launch(&sink);
                let seq = rec.returned()[0]["seqs"][0].as_u64().unwrap();
                (sink, (reg, seq))
            },
            |(reg, seq): &(WindowRegistry, u64)| {
                let _ = main_flush_confirmed(reg, &Principal::from("A"), &[*seq]);
            },
            |point, sink| {
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                let expected = if point == KillPoint::AfterRename {
                    vec![]
                } else {
                    vec![a.clone()]
                };
                assert_eq!(
                    boot_sent(&rec),
                    expected,
                    "{point:?}: the confirm landed or did not"
                );
            },
        );
    }

    /// The journal's writers take the registry's guard, never a bare sink.
    #[test]
    fn the_journal_writers_take_the_registry_guard() {
        let _: fn(&mut Locked<'_>, &[ItemKey]) -> io::Result<Vec<Option<u64>>> = journal_return;
        let _: fn(&mut Locked<'_>, &str) -> io::Result<bool> = drop_entry;
        let _: fn(&mut Locked<'_>, &ItemKey) -> io::Result<bool> = drop_item;
        let _: fn(&mut Locked<'_>, &BTreeMap<ItemKey, ItemKey>) -> io::Result<bool> = rekey_items;
        let _: fn(&mut Locked<'_>, &Principal, &[u64]) -> io::Result<bool> = confirm_main_flush;
        let _: fn(&mut Locked<'_>, &ItemKey, &str) -> io::Result<MoveWrite> = move_write;
        let _: fn(
            &mut Locked<'_>,
            &Principal,
            fn(&mut ProfileSection) -> bool,
        ) -> io::Result<bool> = |locked, principal, f| write_section(locked, principal, f);
    }
}

#[cfg(test)]
mod profile {
    use super::bench::*;
    use super::*;

    fn two_profiles(sink: &Arc<Fake>) -> (Value, Value) {
        let a = section(&[("pane-a", Some("lay-a"), &[tab("a.md")])], &[]);
        let b = section(&[("pane-b", None, &[tab("b.md")])], &[]);
        sink.put(
            WINDOWS_FILE,
            &file_of(0, serde_json::json!({ "A": a.clone(), "B": b.clone() })),
        );
        (a, b)
    }

    #[test]
    fn a_boot_under_b_returns_none_of_a_and_leaves_a_byte_for_byte_then_a_boot_under_a_does() {
        let sink = Fake::new("B");
        let (a, _) = two_profiles(&sink);
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("b.md")]);
        assert_eq!(sink.file()["profiles"]["A"], a);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
    }

    #[test]
    fn a_write_under_b_keeps_a_unchanged() {
        let sink = Fake::new("B");
        let (a, _) = two_profiles(&sink);
        let (reg, _) = reg(&sink, &[("pane-new", None, &[tab("n.md")])]);
        quit_write(&reg);
        let file = sink.file();
        assert_eq!(file["profiles"]["A"], a);
        assert_eq!(held(&file, "B")["pane-new"], vec![tab("n.md")]);
    }

    #[test]
    fn a_section_whose_principal_is_gone_is_dropped_with_a_notice() {
        let sink = Fake::new("B");
        two_profiles(&sink);
        *sink.known.lock().unwrap() = Some(vec![Principal::from("B")]);
        let (_, _, applied) = launch(&sink);
        assert!(sink.file()["profiles"].get("A").is_none());
        assert_eq!(applied.notices.len(), 1, "{:?}", applied.notices);
        assert!(applied.notices[0].contains("a.md"), "{:?}", applied.notices);
    }

    #[test]
    fn a_profiles_read_error_at_boot_keeps_every_section_and_returns_nothing() {
        let sink = Fake::new("B");
        let (a, b) = two_profiles(&sink);
        *sink.principal.lock().unwrap() = None;
        let before = sink.bytes(WINDOWS_FILE);
        let (_, rec, applied) = launch(&sink);
        assert!(boot_sent(&rec).is_empty());
        assert!(applied.notices.is_empty());
        assert_eq!(sink.bytes(WINDOWS_FILE), before, "byte for byte");
        assert_eq!(sink.file()["profiles"]["A"], a);
        assert_eq!(sink.file()["profiles"]["B"], b);
    }

    #[test]
    fn a_recovery_at_boot_with_no_principal_rewrites_the_file_and_returns_nothing() {
        let sink = Fake::new("A");
        let (a, b) = two_profiles(&sink);
        let good = sink.bytes(WINDOWS_FILE).unwrap();
        sink.put_raw(WINDOWS_BAK, &good);
        sink.put_raw(WINDOWS_FILE, b"{ not json");
        *sink.principal.lock().unwrap() = None;
        let (_, rec, applied) = launch(&sink);
        assert!(boot_sent(&rec).is_empty());
        assert_eq!(applied.notices, vec![BAK_NOTICE.to_owned()]);
        assert_eq!(sink.file()["profiles"]["A"], a, "recovered unchanged");
        assert_eq!(sink.file()["profiles"]["B"], b);
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(good), "the good copy is kept");
        // A profile chosen later writes from the recovered file.
        *sink.principal.lock().unwrap() = Some(Principal::from("A"));
        let (later, _) = reg(&sink, &[("pane-x", None, &[tab("x.md")])]);
        quit_write(&later);
        assert_eq!(held(&sink.file(), "A")["pane-x"], vec![tab("x.md")]);
    }

    #[test]
    fn an_unread_profiles_list_drops_no_section() {
        let sink = Fake::new("B");
        let (a, _) = two_profiles(&sink);
        let _ = launch(&sink);
        assert_eq!(sink.file()["profiles"]["A"], a);
    }

    #[test]
    fn the_quit_write_with_no_principal_writes_nothing() {
        let sink = Fake::new("A");
        two_profiles(&sink);
        *sink.principal.lock().unwrap() = None;
        let before = sink.bytes(WINDOWS_FILE);
        let (reg, _) = reg(&sink, &[("pane-x", None, &[tab("x.md")])]);
        quit_write(&reg);
        assert_eq!(sink.bytes(WINDOWS_FILE), before);
        assert_eq!(sink.write_count(), 0);
    }

    #[test]
    fn switch_boot_returns_new_section() {
        let sink = Fake::new("A");
        two_profiles(&sink);
        let (reg, rec, _) = launch(&sink);
        rec.clear();
        // The switch to B: the freeze, the boot return for B, then B's state applied.
        {
            let mut locked = reg.locked();
            Locked::freeze_membership(&mut locked, Frozen::Switch);
            *sink.principal.lock().unwrap() = Some(Principal::from("B"));
            boot_return(&*Locked::sink(&locked), &Principal::from("B")).unwrap();
        }
        assert_eq!(returning(&sink.file(), "B"), vec![tab("b.md")]);
        main_state_applied(&rec, &reg);
        assert_eq!(boot_sent(&rec), vec![tab("b.md")], "sent once");
        assert_eq!(
            Locked::frozen(&reg.locked()),
            None,
            "the switch freeze is cleared"
        );
        quit_write(&reg);
        assert_eq!(
            returning(&sink.file(), "B"),
            vec![tab("b.md")],
            "the quit write keeps them"
        );
    }

    #[test]
    fn profile_switch_return_stays_in_a_section() {
        let sink = Fake::new("A");
        let (_, b) = two_profiles(&sink);
        let a = tab("a.md");
        let (reg, rec) = reg(&sink, &[("pane-a", Some("lay-a"), &[a.clone()])]);
        returns::return_by_kind(&rec, &reg, &[a.clone()], ReturnReason::ProfileSwitch);
        drop(reg);
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![a.clone()]);
        assert_eq!(file["profiles"]["B"], b, "B's section is untouched");
        let sink = sink.reboot("B");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("b.md")], "none of A's");
        assert_eq!(returning(&sink.file(), "A"), vec![a.clone()]);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a], "re-sent once");
    }
}

#[cfg(test)]
mod schema {
    use super::bench::*;
    use super::*;

    fn fixture(name: &str) -> &'static str {
        match name {
            "corrupt" => include_str!("fixtures/windows-corrupt.json"),
            "downgrade" => include_str!("fixtures/windows-downgrade.json"),
            "dup-layout" => include_str!("fixtures/windows-dup-layout.json"),
            _ => unreachable!(),
        }
    }

    #[test]
    fn a_corrupt_file_with_a_bak_one_change_older_recovers_from_the_bak() {
        let sink = Fake::new("A");
        sink.put(
            WINDOWS_BAK,
            &file_of(
                0,
                serde_json::json!({ "A": section(&[("pane-1", None, &[tab("a.md")])], &[]) }),
            ),
        );
        sink.put_raw(WINDOWS_FILE, fixture("corrupt").as_bytes());
        let (_, rec, applied) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
        assert_eq!(applied.notices, vec![BAK_NOTICE.to_owned()]);
        assert!(
            parse(&sink.bytes(WINDOWS_FILE).unwrap()).is_ok(),
            "written back"
        );
    }

    #[test]
    fn a_corrupt_file_and_no_bak_reads_empty_with_a_notice() {
        let sink = Fake::new("A");
        sink.put_raw(WINDOWS_FILE, fixture("corrupt").as_bytes());
        let (_, rec, applied) = launch(&sink);
        assert!(boot_sent(&rec).is_empty());
        assert_eq!(applied.notices, vec![UNRECOVERABLE_NOTICE.to_owned()]);
    }

    #[test]
    fn a_bak_recovery_under_b_returns_only_b_and_keeps_a() {
        let sink = Fake::new("B");
        let a = section(&[("pane-a", None, &[tab("a.md")])], &[]);
        sink.put(
            WINDOWS_BAK,
            &file_of(0, serde_json::json!({ "A": a.clone(), "B": section(&[("pane-b", None, &[tab("b.md")])], &[]) })),
        );
        sink.put_raw(WINDOWS_FILE, fixture("corrupt").as_bytes());
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("b.md")]);
        assert_eq!(sink.file()["profiles"]["A"], a);
    }

    #[test]
    fn a_newer_schema_version_round_trips_with_its_version() {
        let sink = Fake::new("A");
        let mut newer = file_of(
            0,
            serde_json::json!({ "A": section(&[("pane-1", None, &[tab("a.md")])], &[]) }),
        );
        newer["schemaVersion"] = Value::from(SCHEMA_VERSION + 4);
        newer["mainPlacement"] = serde_json::json!({ "x": 1 });
        sink.put(WINDOWS_FILE, &newer);
        let (_, rec, applied) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
        assert!(applied.notices.is_empty(), "not .bak-recovered");
        let file = sink.file();
        assert_eq!(file["schemaVersion"], SCHEMA_VERSION + 4, "never lowered");
        assert_eq!(file["mainPlacement"], newer["mainPlacement"]);
    }

    /// A newer build's file whose top level this build can't parse: `profiles` is an array.
    fn newer_unparseable() -> Value {
        serde_json::json!({
            "schemaVersion": SCHEMA_VERSION + 1,
            "journalSeq": 3,
            "profiles": [{ "principal": "A", "windows": [] }],
        })
    }

    #[test]
    fn a_newer_file_this_build_cannot_parse_survives_a_boot_and_a_quit_byte_for_byte() {
        let sink = Fake::new("A");
        // `.bak` from this build, one change older: the newer file is still never replaced.
        sink.put(
            WINDOWS_BAK,
            &file_of(
                0,
                serde_json::json!({ "A": section(&[("pane-1", None, &[tab("a.md")])], &[]) }),
            ),
        );
        let bak = sink.bytes(WINDOWS_BAK).unwrap();
        sink.put(WINDOWS_FILE, &newer_unparseable());
        let newer = sink.bytes(WINDOWS_FILE).unwrap();
        let (booted, rec, applied) = launch(&sink);
        assert!(
            boot_sent(&rec).is_empty(),
            "nothing returned from the older .bak"
        );
        assert_eq!(applied.notices, vec![NEWER_NOTICE.to_owned()]);
        let (with_satellite, _) = reg(&sink, &[("pane-2", None, &[tab("b.md")])]);
        quit_write(&with_satellite);
        quit_write(&booted);
        assert!(
            write_section(&mut booted.locked(), &Principal::from("A"), |_| true).is_err(),
            "every write that session refuses"
        );
        assert_eq!(sink.write_count(), 0);
        assert_eq!(sink.bytes(WINDOWS_FILE), Some(newer), "byte for byte");
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(bak));
    }

    #[test]
    fn a_newer_bak_behind_a_corrupt_file_is_never_written_over() {
        let sink = Fake::new("A");
        sink.put(WINDOWS_BAK, &newer_unparseable());
        let bak = sink.bytes(WINDOWS_BAK).unwrap();
        sink.put_raw(WINDOWS_FILE, fixture("corrupt").as_bytes());
        let (booted, _, applied) = launch(&sink);
        assert_eq!(applied.notices, vec![NEWER_NOTICE.to_owned()]);
        quit_write(&booted);
        assert_eq!(sink.write_count(), 0);
        assert_eq!(
            sink.bytes(WINDOWS_FILE),
            Some(fixture("corrupt").as_bytes().to_vec())
        );
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(bak));
    }

    #[test]
    fn a_malformed_entry_and_a_malformed_key_survive_a_write() {
        let sink = Fake::new("A");
        let bad_entry = serde_json::json!({ "kind": "satellite", "items": "nope" });
        let bad_key = serde_json::json!({ "kind": "tab", "id": 7 });
        sink.put(
            WINDOWS_FILE,
            &file_of(
                0,
                serde_json::json!({ "A": {
                    "windows": [
                        bad_entry.clone(),
                        { "label": "pane-1", "kind": "satellite", "layoutRef": null,
                          "items": [tab("a.md"), bad_key.clone()], "bounds": null },
                    ],
                    "returning": [],
                }}),
            ),
        );
        let (reg, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")], "the rest still reads");
        quit_write(&reg);
        let file = sink.file();
        let windows = file["profiles"]["A"]["windows"].as_array().unwrap();
        assert!(windows.contains(&bad_entry), "{windows:?}");
        let entry = windows.iter().find(|w| w["label"] == "pane-1");
        assert_eq!(
            entry.map(|w| w["items"].clone()),
            Some(serde_json::json!([bad_key])),
            "the unparsed key stays in its entry: {windows:?}"
        );
    }

    #[test]
    fn the_downgrade_fixture_returns_known_items_of_an_unknown_window_kind() {
        let sink = Fake::new("A");
        sink.put_raw(WINDOWS_FILE, fixture("downgrade").as_bytes());
        let (reg, rec, _) = launch(&sink);
        let sent = boot_sent(&rec);
        assert!(sent.contains(&tab("from-newer.md")), "{sent:?}");
        assert!(
            sent.contains(&key("hologram", "h-1")),
            "an unknown item kind is sent: {sent:?}"
        );
        quit_write(&reg);
        let file = sink.file();
        let windows = file["profiles"]["A"]["windows"].as_array().unwrap();
        assert!(
            windows.iter().any(|w| w["kind"] == "cockpit"),
            "the newer kind is kept: {windows:?}"
        );
    }

    #[test]
    fn unknown_fields_on_the_file_a_section_and_an_entry_survive_a_read_and_a_write() {
        let sink = Fake::new("A");
        let mut file = file_of(
            0,
            serde_json::json!({ "A": section(&[("pane-1", Some("lay-1"), &[tab("a.md")])], &[]) }),
        );
        file["fromNewer"] = Value::from(1);
        file["profiles"]["A"]["sectionExtra"] = Value::from("s");
        file["profiles"]["A"]["windows"][0]["placement"] = serde_json::json!({ "screen": 2 });
        sink.put(WINDOWS_FILE, &file);
        let (reg, _, _) = launch(&sink);
        // The registry now holds a satellite with that label again, as a restore would.
        let rec = Rec::default();
        reg.add_satellite(&rec, "pane-1").unwrap();
        quit_write(&reg);
        let after = sink.file();
        assert_eq!(after["fromNewer"], 1);
        assert_eq!(after["profiles"]["A"]["sectionExtra"], "s");
        assert_eq!(
            after["profiles"]["A"]["windows"][0]["placement"],
            serde_json::json!({ "screen": 2 })
        );
    }

    #[test]
    fn two_windows_naming_one_layout_the_first_by_label_keeps_it() {
        let sink = Fake::new("A");
        sink.put_raw(WINDOWS_FILE, fixture("dup-layout").as_bytes());
        let (file, _) = read_windows_file(sink.dir.path());
        let Some(Slot::Read(section)) = file.profiles.get("A") else {
            panic!("section A reads");
        };
        let by_label: BTreeMap<&str, (&Option<String>, usize)> = section
            .windows
            .iter()
            .filter_map(|w| match w {
                Slot::Read(w) => Some((w.label.as_str(), (&w.layout_ref, w.items.len()))),
                Slot::Raw(_) => None,
            })
            .collect();
        assert_eq!(by_label["pane-a"], (&Some("layout:shared".to_owned()), 1));
        assert_eq!(by_label["pane-b"], (&None, 2), "cleared, items intact");
    }
}

#[cfg(test)]
mod quit_boot {
    use super::bench::*;
    use super::*;
    use crate::windows::moves::{move_item, MoveStart, NEW_WINDOW};

    #[test]
    fn quit_with_two_satellites_keeps_both_entries() {
        let sink = Fake::new("A");
        let (reg, rec) = reg(
            &sink,
            &[
                ("pane-1", Some("lay-1"), &[tab("a.md")]),
                ("pane-2", None, &[tab("b.md")]),
            ],
        );
        assert_eq!(
            quit_freeze(&rec, &reg),
            vec![
                MAIN_LABEL.to_owned(),
                "pane-1".to_owned(),
                "pane-2".to_owned()
            ],
            "the flush asks every window"
        );
        quit_write(&reg);
        assert_eq!(
            held(&sink.file(), "A"),
            BTreeMap::from([
                ("pane-1".to_owned(), vec![tab("a.md")]),
                ("pane-2".to_owned(), vec![tab("b.md")]),
            ])
        );
    }

    #[test]
    fn quit_during_a_pending_move_aborts_it_and_after_a_reboot_the_item_is_in_its_source() {
        let sink = Fake::new("A");
        let (reg, rec) = reg(&sink, &[("pane-1", None, &[tab("a.md")])]);
        let MoveStart::Started { target, .. } =
            move_item(&rec, &reg, "pane-1", &tab("a.md"), NEW_WINDOW, true)
        else {
            panic!("the move starts");
        };
        rec.clear();
        quit_freeze(&rec, &reg);
        let aborted: Vec<_> = rec
            .fx
            .borrow()
            .iter()
            .filter_map(|f| match f {
                Fx::Event(_, e, p) if e == moves::MOVE_ABORTED_EVENT => Some(p["reason"].clone()),
                _ => None,
            })
            .collect();
        assert_eq!(aborted, vec![Value::from("quit")]);
        assert!(rec.fx.borrow().contains(&Fx::Destroyed(target.clone())));
        quit_write(&reg);
        let file = sink.file();
        assert_eq!(
            held(&file, "A"),
            BTreeMap::from([("pane-1".to_owned(), vec![tab("a.md")])]),
            "the source holds it and the half-made target is not written"
        );
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
    }

    #[test]
    fn a_window_open_racing_the_quit_is_refused_as_frozen_and_creates_no_window() {
        let sink = Fake::new("A");
        let (reg, rec) = reg(&sink, &[]);
        quit_freeze(&rec, &reg);
        rec.clear();
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("a.md"), NEW_WINDOW, true);
        assert_eq!(
            out,
            MoveStart::Refused {
                reason: moves::reason::FROZEN.to_owned(),
                text: None,
            }
        );
        assert!(rec.fx.borrow().is_empty(), "{:?}", rec.fx.borrow());
    }

    #[test]
    fn a_quit_upgrades_a_switch_freeze_and_main_s_hook_never_lifts_it() {
        let sink = Fake::new("A");
        let (reg, rec) = reg(&sink, &[]);
        Locked::freeze_membership(&mut reg.locked(), Frozen::Switch);
        quit_freeze(&rec, &reg);
        Locked::freeze_membership(&mut reg.locked(), Frozen::Switch);
        main_state_applied(&rec, &reg);
        assert_eq!(Locked::frozen(&reg.locked()), Some(Frozen::Quit));
    }

    #[test]
    fn the_flush_step_asks_each_label_and_waits_once() {
        let rec = Rec::default();
        let (send, answer) = tokio::sync::oneshot::channel();
        send.send(()).unwrap();
        tauri::async_runtime::block_on(quit_flush_step(&rec, &[MAIN_LABEL.to_owned()], answer));
        assert_eq!(
            *rec.fx.borrow(),
            vec![Fx::Event(
                MAIN_LABEL.to_owned(),
                QUIT_FLUSH_EVENT.to_owned(),
                Value::Null
            )]
        );
    }

    #[test]
    fn boot_returns_a_tab_a_workspace_and_an_unknown_kind_to_main() {
        let sink = Fake::new("A");
        let items = [
            tab("a.md"),
            key("workspace", "ws-1"),
            key("hologram", "h-1"),
        ];
        sink.put(
            WINDOWS_FILE,
            &file_of(0, serde_json::json!({ "A": section(&[("pane-1", None, &items[..1]), ("pane-2", None, &items[1..])], &[]) })),
        );
        let (reg, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), items.to_vec());
        for k in &items {
            assert_eq!(reg.owner(k), MAIN_LABEL);
        }
        assert_eq!(rec.returned()[0]["reason"], "boot");
    }

    #[test]
    fn a_tile_key_in_the_active_section_returns_at_boot_and_the_other_section_is_untouched() {
        let sink = Fake::new("A");
        let (a_tile, b_tile) = (key("tile", "agent:acme:docs/ada"), key("tile", "tab-7"));
        let b = section(&[("pane-b", None, std::slice::from_ref(&b_tile))], &[]);
        sink.put(
            WINDOWS_FILE,
            &file_of(
                0,
                serde_json::json!({
                    "A": section(&[("pane-a", None, std::slice::from_ref(&a_tile))], &[]),
                    "B": b.clone(),
                }),
            ),
        );
        let (reg, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a_tile.clone()]);
        assert_eq!(reg.owner(&a_tile), MAIN_LABEL);
        assert_eq!(sink.file()["profiles"]["B"], b);
    }

    #[test]
    fn tiles_off_boot_returns_everything() {
        // With tiles off no window is restored (none is yet, either way): the boot return is
        // the whole of it, and every item reaches `main` as an ordinary item.
        let sink = Fake::new("A");
        sink.put(
            WINDOWS_FILE,
            &file_of(0, serde_json::json!({ "A": section(
                &[("pane-1", Some("lay-1"), &[tab("a.md"), tab("b.md")]), ("pane-2", Some("lay-2"), &[tab("c.md")])],
                &[],
            ) })),
        );
        let (_, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![tab("a.md"), tab("b.md"), tab("c.md")]);
    }

    #[test]
    fn tiles_off_keeps_layout_refs() {
        let sink = Fake::new("A");
        sink.put(
            WINDOWS_FILE,
            &file_of(0, serde_json::json!({ "A": section(
                &[("pane-1", Some("lay-1"), &[tab("a.md")]), ("pane-2", Some("lay-2"), &[tab("c.md")])],
                &[],
            ) })),
        );
        let _ = launch(&sink);
        let file = sink.file();
        let windows = file["profiles"]["A"]["windows"].as_array().unwrap();
        let refs: Vec<(&str, &str)> = windows
            .iter()
            .map(|w| {
                (
                    w["label"].as_str().unwrap(),
                    w["layoutRef"].as_str().unwrap(),
                )
            })
            .collect();
        assert_eq!(refs, vec![("pane-1", "lay-1"), ("pane-2", "lay-2")]);
        assert!(windows.iter().all(|w| w["items"] == serde_json::json!([])));
        let names: Vec<String> = std::fs::read_dir(sink.dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(
            names.iter().all(|n| n.starts_with(WINDOWS_FILE)),
            "no Layout file is touched: {names:?}"
        );
    }

    #[test]
    fn boot_close_reboot_does_not_return() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        sink.put(
            WINDOWS_FILE,
            &file_of(
                0,
                serde_json::json!({ "A": section(&[("pane-1", None, &[a.clone()])], &[]) }),
            ),
        );
        let (reg, rec, _) = launch(&sink);
        assert_eq!(boot_sent(&rec), vec![a]);
        let seq = rec.returned()[0]["seqs"][0]
            .as_u64()
            .expect("the boot entry has a seq");
        // `main` opened it, saved and confirmed; then the user closed it.
        assert!(main_flush_confirmed(&reg, &Principal::from("A"), &[seq]).unwrap());
        drop(reg);
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert!(boot_sent(&rec).is_empty());
    }

    #[test]
    fn window_move_commit_kill_rows() {
        let a = tab("a.md");
        kill_rows(
            || {
                let sink = Fake::new("A");
                let made = live(
                    &sink,
                    &[("pane-1", None, &[a.clone()]), ("pane-2", None, &[])],
                );
                (sink, made)
            },
            |(reg, rec): &(WindowRegistry, Rec)| {
                commit(rec, reg, "pane-1", &a, "pane-2");
            },
            |point, sink| {
                let file = sink.file();
                assert_eq!(
                    everywhere(&file, "A"),
                    vec![a.clone()],
                    "{point:?}: held once"
                );
                let label = if point == KillPoint::AfterRename {
                    "pane-2"
                } else {
                    "pane-1"
                };
                assert_eq!(held(&file, "A")[label], vec![a.clone()], "{point:?}");
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                assert_eq!(boot_sent(&rec), vec![a.clone()], "{point:?}: re-sent once");
            },
        );
    }

    #[test]
    fn a_move_into_main_killed_at_each_point_is_held_once_and_re_sent_once() {
        let a = tab("a.md");
        kill_rows(
            || {
                let sink = Fake::new("A");
                let made = live(&sink, &[("pane-1", None, &[a.clone()])]);
                (sink, made)
            },
            |(reg, rec): &(WindowRegistry, Rec)| {
                commit(rec, reg, "pane-1", &a, MAIN_LABEL);
            },
            |point, sink| {
                let file = sink.file();
                assert_eq!(
                    everywhere(&file, "A"),
                    vec![a.clone()],
                    "{point:?}: held once"
                );
                let journaled = point == KillPoint::AfterRename;
                assert_eq!(
                    returning(&file, "A"),
                    if journaled { vec![a.clone()] } else { vec![] },
                    "{point:?}"
                );
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                assert_eq!(boot_sent(&rec), vec![a.clone()], "{point:?}: re-sent once");
            },
        );
    }

    /// Accepted as today: `main` closed the tab for the hand-off, and the process died before
    /// the commit write, so neither store holds the item.
    #[test]
    fn a_main_source_move_killed_before_its_commit_write_loses_the_item() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[])]);
        *sink.kill_at.lock().unwrap() = Some(KillPoint::BeforeBak);
        commit(&rec, &reg, MAIN_LABEL, &a, "pane-1");
        drop(reg);
        assert!(everywhere(&sink.file(), "A").is_empty());
        let sink = sink.reboot("A");
        let (_, rec, _) = launch(&sink);
        assert!(boot_sent(&rec).is_empty());
    }
}

#[cfg(test)]
mod resend {
    use super::bench::*;
    use super::*;

    fn one_outstanding(sink: &Arc<Fake>) {
        sink.put(
            WINDOWS_FILE,
            &file_of(
                4,
                serde_json::json!({ "A": section(&[], &[(4, tab("a.md"))]) }),
            ),
        );
    }

    #[test]
    fn returning_is_sent_once_per_call() {
        let sink = Fake::new("A");
        one_outstanding(&sink);
        let (reg, rec) = reg(&sink, &[]);
        boot(&Rec::default(), &reg, false);
        assert!(rec.returned().is_empty(), "boot itself sends nothing");
        main_state_applied(&rec, &reg);
        assert_eq!(rec.returned().len(), 1);
        assert_eq!(boot_sent(&rec), vec![tab("a.md")]);
    }

    #[test]
    fn a_second_call_re_sends_an_outstanding_entry() {
        let sink = Fake::new("A");
        one_outstanding(&sink);
        let (reg, rec, _) = launch(&sink);
        main_state_applied(&rec, &reg);
        assert_eq!(boot_sent(&rec), vec![tab("a.md"), tab("a.md")]);
    }

    #[test]
    fn window_ready_from_main_or_a_satellite_sends_nothing() {
        let sink = Fake::new("A");
        one_outstanding(&sink);
        let (reg, rec) = reg(&sink, &[]);
        boot(&Rec::default(), &reg, false);
        reg.add_satellite(&rec, "pane-1").unwrap();
        moves::window_ready(&rec, &reg, MAIN_LABEL).unwrap();
        moves::window_ready(&rec, &reg, "pane-1").unwrap();
        assert!(rec.returned().is_empty());
    }

    #[test]
    fn a_key_a_satellite_holds_now_is_not_sent() {
        let sink = Fake::new("A");
        one_outstanding(&sink);
        let (reg, rec) = reg(&sink, &[("pane-1", None, &[tab("a.md")])]);
        boot(&Rec::default(), &reg, false);
        main_state_applied(&rec, &reg);
        assert!(rec.returned().is_empty());
        assert_eq!(reg.owner(&tab("a.md")), "pane-1");
    }

    #[test]
    fn notices_are_handed_out_once() {
        let sink = Fake::new("A");
        sink.put_raw(WINDOWS_FILE, b"not json");
        let (reg, rec, applied) = launch(&sink);
        assert_eq!(applied.notices.len(), 1);
        assert!(main_state_applied(&rec, &reg).notices.is_empty());
    }
}

/// The team rename's writes, in the writer's filter (`windows::persist::writer`).
#[cfg(test)]
mod writer_team_rekey {
    use super::bench::*;
    use super::*;
    use crate::windows::registry::test_host::Recorder;

    fn of(team: &str, name: &str) -> ItemKey {
        ItemKey {
            kind: "tab".into(),
            team: team.into(),
            id: format!("/r/acme/{name}/content/a.md"),
        }
    }

    fn rename(reg: &WindowRegistry) -> Result<(), String> {
        reg.rekey_team(&Recorder::default(), "acme:old", "acme:new", "old", "new")
            .map(|_| ())
    }

    #[test]
    fn a_crash_after_the_rekey_boots_with_the_new_key_and_before_it_with_the_old() {
        let (old, new) = (of("acme:old", "old"), of("acme:new", "new"));
        kill_rows(
            || {
                let sink = Fake::new("A");
                let made = live(&sink, &[("pane-1", None, &[old.clone()])]);
                (sink, made)
            },
            |(reg, _): &(WindowRegistry, Rec)| {
                let _ = rename(reg);
            },
            |point, sink| {
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                let expected = if point == KillPoint::AfterRename {
                    new.clone()
                } else {
                    old.clone()
                };
                assert_eq!(boot_sent(&rec), vec![expected], "{point:?}");
            },
        );
    }

    #[test]
    fn a_returned_but_unconfirmed_item_renamed_before_a_crash_boots_under_the_new_key() {
        let sink = Fake::new("A");
        let (old, new) = (of("acme:old", "old"), of("acme:new", "new"));
        sink.put_file(&file_of(
            4,
            serde_json::json!({ "A": section(&[], &[(4, old.clone())]) }),
        ));
        let (reg, _) = reg(&sink, &[]);
        rename(&reg).unwrap();
        assert_eq!(returning(&sink.file(), "A"), vec![new.clone()]);
        assert_eq!(seqs(&sink.file(), "A"), vec![4], "the seq stays");
        drop(reg);
        let (_, rec, _) = launch(&sink.reboot("A"));
        assert_eq!(boot_sent(&rec), vec![new]);
    }

    #[test]
    fn with_no_principal_the_rekey_writes_nothing_and_stands_in_memory() {
        let sink = Fake::new("A");
        let (old, new) = (of("acme:old", "old"), of("acme:new", "new"));
        let (reg, _) = live(&sink, &[("pane-1", None, &[old.clone()])]);
        *sink.principal.lock().unwrap() = None;
        let n = sink.write_count();
        rename(&reg).unwrap();
        assert_eq!(sink.write_count(), n);
        assert_eq!(reg.owner(&new), "pane-1");
        assert_eq!(held(&sink.file(), "A")["pane-1"], vec![old]);
    }

    #[test]
    fn a_failed_write_leaves_the_keys() {
        let sink = Fake::new("A");
        let old = of("acme:old", "old");
        let (reg, _) = live(&sink, &[("pane-1", None, &[old.clone()])]);
        *sink.fail_writes.lock().unwrap() = true;
        assert!(rename(&reg).is_err());
        assert_eq!(reg.owner(&old), "pane-1");
        *sink.fail_writes.lock().unwrap() = false;
        assert_eq!(held(&sink.file(), "A")["pane-1"], vec![old]);
    }
}

#[cfg(test)]
mod geometry {
    use super::bench::*;
    use super::*;
    use crate::windows::lifecycle::bench::{run, satellite, Answer, Host, WAIT};
    use crate::windows::lifecycle::{self, Lifecycle};
    use crate::windows::placement::fixtures::{a, b, b_resized, b_twin, on_a, saved, SHOWN};
    use crate::windows::placement::RescuedOn;
    use std::time::Duration;

    fn at(x: f64) -> Placement {
        saved(&b(), x, 50.0, 1000.0, 700.0, false)
    }

    fn placement_in(file: &Value, principal: &str, label: &str) -> Option<Placement> {
        let windows = file["profiles"][principal]["windows"].as_array()?;
        let entry = windows.iter().find(|w| w["label"] == label)?;
        serde_json::from_value(entry["placement"].clone()).ok()
    }

    fn main_placement(file: &Value) -> Option<Placement> {
        serde_json::from_value(file["mainPlacement"].clone()).ok()
    }

    fn written(sink: &Fake) -> Vec<Value> {
        sink.written.lock().unwrap().clone()
    }

    #[test]
    fn ten_moves_write_once_with_the_last_placement() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("a.md")])]);
        let before = written(&sink).len();
        let mut armed = 0;
        for i in 0..10 {
            if person_placed(&mut reg.locked(), "pane-1", false, Some(at(f64::from(i)))) {
                armed += 1;
            }
        }
        assert_eq!(armed, 1, "one timer for the burst");
        assert_eq!(written(&sink).len(), before, "nothing written before the debounce");
        flush_geometry(&reg);
        let after = written(&sink);
        assert_eq!(after.len(), before + 1);
        assert_eq!(placement_in(&sink.file(), "A", "pane-1"), Some(at(9.0)));
        flush_geometry(&reg);
        assert_eq!(written(&sink).len(), before + 1, "the timer finds nothing left");
    }

    #[test]
    fn a_membership_write_in_between_is_not_delayed_and_carries_the_placement() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("a.md"), tab("b.md")])]);
        assert!(person_placed(&mut reg.locked(), "pane-1", false, Some(at(7.0))));
        let before = written(&sink).len();
        assert!(drop_item(&mut reg.locked(), &tab("b.md")).unwrap());
        assert_eq!(written(&sink).len(), before + 1, "written at once");
        let file = sink.file();
        assert_eq!(held(&file, "A")["pane-1"], vec![tab("a.md")]);
        assert_eq!(placement_in(&file, "A", "pane-1"), Some(at(7.0)));
    }

    #[test]
    fn quit_flushes_a_pending_placement() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("a.md")])]);
        person_placed(&mut reg.locked(), "pane-1", false, Some(at(3.0)));
        let mut locked = reg.locked();
        assert!(Locked::set_placement(&mut locked, MAIN_LABEL, saved(&a(), 10.0, 20.0, 1200.0, 800.0, false)));
        drop(locked);
        quit_write(&reg);
        let file = sink.file();
        assert_eq!(placement_in(&file, "A", "pane-1"), Some(at(3.0)));
        assert_eq!(
            main_placement(&file),
            Some(saved(&a(), 10.0, 20.0, 1200.0, 800.0, false))
        );
        assert_eq!(*Locked::geometry(&mut reg.locked()), None);
    }

    #[test]
    fn profile_switch_flushes_pending() {
        let sink = Fake::new("A");
        let reg = WindowRegistry::with_persist_sink(Arc::clone(&sink) as Arc<dyn PersistSink>);
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        quit_write(&reg);
        person_placed(&mut reg.locked(), "pane-1", false, Some(at(5.0)));
        let before = written(&sink).len();
        host.answer("pane-1", Answer::Clean);
        run(lifecycle::return_all(&host, &reg, &life, WAIT)).unwrap();
        let writes = written(&sink);
        // The first write of the switch is the placement, while A's satellite still holds its
        // item: the returns come after it.
        let first = &writes[before];
        assert_eq!(placement_in(first, "A", "pane-1"), Some(at(5.0)));
        assert_eq!(held(first, "A")["pane-1"], vec![tab("a.md")]);
        assert!(writes.len() > before + 1, "the returns write after the placement");
        *sink.principal.lock().unwrap() = Some(Principal::from("B"));
        restore_active_section(&host, &reg, false);
        flush_geometry(&reg);
        let file = sink.file();
        assert!(file["profiles"]["B"]["windows"]
            .as_array()
            .map_or(true, |w| w.iter().all(|e| e.get("placement").is_none())));
        for later in &written(&sink)[before + 1..] {
            assert!(later["profiles"]["B"]["windows"]
                .as_array()
                .map_or(true, |w| w.iter().all(|e| e["label"] != "pane-1")));
        }
    }

    #[test]
    fn debounce_binds_principal() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("a.md")])]);
        assert!(person_placed(&mut reg.locked(), "pane-1", false, Some(at(4.0))));
        *sink.principal.lock().unwrap() = Some(Principal::from("B"));
        flush_geometry(&reg);
        let file = sink.file();
        assert_eq!(placement_in(&file, "A", "pane-1"), Some(at(4.0)));
        assert!(file["profiles"].get("B").is_none(), "B's section is untouched");
    }

    #[test]
    fn a_change_under_another_profile_writes_the_waiting_one_first() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("a.md")])]);
        person_placed(&mut reg.locked(), "pane-1", false, Some(at(1.0)));
        *sink.principal.lock().unwrap() = Some(Principal::from("B"));
        let armed = person_placed(&mut reg.locked(), MAIN_LABEL, false, Some(at(2.0)));
        assert!(!armed, "the timer is already armed");
        assert_eq!(placement_in(&sink.file(), "A", "pane-1"), Some(at(1.0)));
    }

    #[test]
    fn an_entry_without_or_with_an_unreadable_placement_keeps_its_items() {
        let entry = |placement: Value| {
            serde_json::json!({
                "label": "pane-1", "kind": "satellite", "layoutRef": null,
                "items": [tab("a.md")], "bounds": null, "placement": placement,
            })
        };
        let no_key = serde_json::json!({"x": 1.0, "y": 2.0, "width": 3.0, "height": 4.0, "maximized": false});
        let mut no_max = serde_json::to_value(at(1.0)).unwrap();
        no_max.as_object_mut().unwrap().remove("maximized");
        for raw in [Value::Null, Value::String("x".into()), no_key, no_max] {
            let window: PersistedWindow = serde_json::from_value(entry(raw)).unwrap();
            assert_eq!(placement_of(&window.placement), None);
            assert_eq!(window.items, vec![Slot::Read(tab("a.md"))]);
        }
        let missing: PersistedWindow = serde_json::from_value(serde_json::json!({
            "label": "pane-1", "kind": "satellite", "items": [tab("a.md")],
        }))
        .unwrap();
        assert_eq!(placement_of(&missing.placement), None);
        let file: WindowsFile = serde_json::from_value(serde_json::json!({
            "schemaVersion": SCHEMA_VERSION, "mainPlacement": {"x": 1},
        }))
        .unwrap();
        assert_eq!(placement_of(&file.main_placement), None);
    }

    #[test]
    fn a_rewrite_keeps_placement_and_main_placement() {
        let sink = Fake::new("A");
        let mut window = section(&[("pane-1", None, &[tab("a.md")])], &[]);
        let mut placement = serde_json::to_value(at(8.0)).unwrap();
        // A newer build's fields inside a placement and its monitor key.
        placement["space"] = serde_json::json!(4);
        placement["monitorKey"]["displayId"] = serde_json::json!("d-1");
        window["windows"][0]["placement"] = placement.clone();
        let mut file = file_of(0, serde_json::json!({ "A": window }));
        let mut main = serde_json::to_value(saved(&a(), 1.0, 2.0, 900.0, 600.0, true)).unwrap();
        main["monitorKey"]["displayId"] = serde_json::json!("d-0");
        file["mainPlacement"] = main.clone();
        sink.put_file(&file);
        // An older build's reader keeps both through its extras; this one reads them.
        let parsed: WindowsFile = serde_json::from_value(file.clone()).unwrap();
        assert_eq!(serde_json::to_value(&parsed).unwrap(), file);
        let (reg, _) = reg(&sink, &[("pane-1", None, &[tab("a.md")])]);
        quit_write(&reg);
        let after = sink.file();
        assert_eq!(placement_in(&after, "A", "pane-1"), Some(at(8.0)), "extras never differ");
        assert_eq!(main_placement(&after), Some(saved(&a(), 1.0, 2.0, 900.0, 600.0, true)));
        assert_eq!(after["profiles"]["A"]["windows"][0]["placement"], placement);
        assert_eq!(after["mainPlacement"], main);
    }

    #[test]
    fn a_newer_build_s_fields_at_every_level_survive_a_rewrite() {
        let sink = Fake::new("A");
        let key = serde_json::to_value(tab("a.md")).unwrap();
        let file = serde_json::json!({
            "schemaVersion": SCHEMA_VERSION,
            "journalSeq": 1,
            "top": "t",
            "mainPlacement": {
                "monitorKey": {
                    "name": "DELL",
                    "size": {"width": 1920, "height": 1080},
                    "position": {"x": 1440, "y": 0},
                    "displayId": "d-0",
                },
                "x": 1.0, "y": 2.0, "width": 900.0, "height": 600.0, "maximized": false,
                "space": 1,
            },
            "profiles": {"A": {
                "section": "s",
                "windows": [{
                    "label": "pane-1", "kind": "satellite", "layoutRef": null,
                    "items": [key], "bounds": null, "entry": "e",
                    "placement": {
                        "monitorKey": {
                            "name": "DELL",
                            "size": {"width": 1920, "height": 1080},
                            "position": {"x": 1440, "y": 0},
                            "displayId": "d-1",
                        },
                        "x": 8.0, "y": 50.0, "width": 1000.0, "height": 700.0,
                        "maximized": false, "space": 2,
                    },
                }],
                "returning": [{"seq": 1, "key": serde_json::to_value(tab("b.md")).unwrap(), "journal": "j"}],
            }},
        });
        sink.put_file(&file);
        let (reg, _) = reg(&sink, &[("pane-1", None, &[tab("a.md")])]);
        quit_write(&reg);
        assert_eq!(sink.file(), file, "the rewrite writes back every field it did not read");
    }

    #[test]
    fn maximize_then_unmaximize_keeps_the_normal_bounds() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("a.md")])]);
        person_placed(&mut reg.locked(), "pane-1", false, Some(at(6.0)));
        let zoomed = saved(&b(), 0.0, 0.0, 1920.0, 1052.0, false);
        person_placed(&mut reg.locked(), "pane-1", true, Some(zoomed));
        let mut maximized = at(6.0);
        maximized.maximized = true;
        assert_eq!(Locked::placement_of(&reg.locked(), "pane-1"), Some(maximized));
        person_placed(&mut reg.locked(), "pane-1", false, Some(at(6.0)));
        assert_eq!(Locked::placement_of(&reg.locked(), "pane-1"), Some(at(6.0)));
    }

    // ── AC 3's table: one row each, `classify`'s result and its effect ──

    fn moved<'m>(monitors: &'m [MonitorInfo], read: Placement) -> Seen<'m> {
        Seen {
            state: SHOWN,
            maximized: false,
            monitors,
            read: Some(read),
        }
    }

    /// `pane-1` with its home `at(100.0)` on `b`.
    fn at_home(sink: &Arc<Fake>) -> WindowRegistry {
        let (reg, _) = live(sink, &[("pane-1", None, &[tab("a.md")])]);
        assert!(Locked::set_placement(
            &mut reg.locked(),
            "pane-1",
            at(100.0)
        ));
        reg
    }

    #[test]
    fn row_no_home_not_rescued_is_the_person_s_first_home() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[]);
        let now = Instant::now();
        let (class, _) = window_moved(
            &mut reg.locked(),
            MAIN_LABEL,
            moved(&[a(), b()], at(5.0)),
            now,
        );
        assert_eq!(class, Classified::Person { maximized: false });
        let locked = reg.locked();
        assert_eq!(Locked::placement_of(&locked, MAIN_LABEL), Some(at(5.0)));
        assert_eq!(Locked::previous_home_of(&locked, MAIN_LABEL), None);
    }

    #[test]
    fn row_at_home_listed_is_the_person_s_and_holds_the_earliest_home() {
        let sink = Fake::new("A");
        let reg = at_home(&sink);
        let t0 = Instant::now();
        let list = [a(), b()];
        let (class, _) = window_moved(&mut reg.locked(), "pane-1", moved(&list, at(200.0)), t0);
        assert_eq!(class, Classified::Person { maximized: false });
        assert_eq!(
            Locked::placement_of(&reg.locked(), "pane-1"),
            Some(at(200.0))
        );
        assert_eq!(
            Locked::previous_home_of(&reg.locked(), "pane-1"),
            Some((at(100.0), t0))
        );
        // A second event 0.2 s later keeps the first home held.
        let t1 = t0 + Duration::from_millis(200);
        window_moved(&mut reg.locked(), "pane-1", moved(&list, at(300.0)), t1);
        assert_eq!(
            Locked::previous_home_of(&reg.locked(), "pane-1"),
            Some((at(100.0), t0))
        );
        // At exactly 1.0 s it is still held; past it the next move holds its own.
        let t2 = t0 + Duration::from_secs(1);
        window_moved(&mut reg.locked(), "pane-1", moved(&list, at(400.0)), t2);
        assert_eq!(
            Locked::previous_home_of(&reg.locked(), "pane-1"),
            Some((at(100.0), t0))
        );
        let t3 = t0 + Duration::from_millis(1100);
        window_moved(&mut reg.locked(), "pane-1", moved(&list, at(500.0)), t3);
        assert_eq!(
            Locked::previous_home_of(&reg.locked(), "pane-1"),
            Some((at(400.0), t3))
        );
    }

    #[test]
    fn row_at_home_not_listed_is_the_os_s_and_writes_nothing() {
        for list in [vec![a()], vec![a(), b_resized()], vec![a(), b_twin()]] {
            let sink = Fake::new("A");
            let reg = at_home(&sink);
            let (class, arm) = window_moved(
                &mut reg.locked(),
                "pane-1",
                moved(&list, on_a(10.0)),
                Instant::now(),
            );
            assert_eq!(class, Classified::OsRelocation, "{list:?}");
            assert!(!arm);
            assert_eq!(
                Locked::placement_of(&reg.locked(), "pane-1"),
                Some(at(100.0))
            );
        }
    }

    #[test]
    fn row_rescued_on_a_listed_monitor_is_the_person_s_and_clears_the_rescue() {
        let sink = Fake::new("A");
        let reg = at_home(&sink);
        {
            let mut locked = reg.locked();
            Locked::set_rescued_on(
                &mut locked,
                "pane-1",
                Some(RescuedOn::On(MonitorInfo::key(&a()))),
            );
            Locked::set_previous_home(&mut locked, "pane-1", Some((at(1.0), Instant::now())));
        }
        let (class, _) = window_moved(
            &mut reg.locked(),
            "pane-1",
            moved(&[a()], on_a(30.0)),
            Instant::now(),
        );
        assert_eq!(class, Classified::Person { maximized: false });
        let locked = reg.locked();
        assert_eq!(Locked::placement_of(&locked, "pane-1"), Some(on_a(30.0)));
        assert_eq!(Locked::rescued_on_of(&locked, "pane-1"), None);
        assert_eq!(Locked::previous_home_of(&locked, "pane-1"), None);
    }

    #[test]
    fn row_rescued_with_no_monitor_is_the_os_s_when_monitors_arrive() {
        let sink = Fake::new("A");
        let reg = at_home(&sink);
        Locked::set_rescued_on(&mut reg.locked(), "pane-1", Some(RescuedOn::NoMonitor));
        let (class, _) = window_moved(
            &mut reg.locked(),
            "pane-1",
            moved(&[a()], on_a(30.0)),
            Instant::now(),
        );
        assert_eq!(class, Classified::OsRelocation);
        assert_eq!(
            Locked::placement_of(&reg.locked(), "pane-1"),
            Some(at(100.0))
        );
    }

    #[test]
    fn row_rescued_on_a_monitor_not_listed_is_the_os_s_and_home_is_kept() {
        let sink = Fake::new("A");
        let reg = at_home(&sink);
        Locked::set_rescued_on(
            &mut reg.locked(),
            "pane-1",
            Some(RescuedOn::On(MonitorInfo::key(&a()))),
        );
        let (class, _) = window_moved(
            &mut reg.locked(),
            "pane-1",
            moved(&[b()], at(30.0)),
            Instant::now(),
        );
        assert_eq!(class, Classified::OsRelocation);
        let locked = reg.locked();
        assert_eq!(Locked::placement_of(&locked, "pane-1"), Some(at(100.0)));
        assert!(Locked::rescued_on_of(&locked, "pane-1").is_some());
    }

    #[test]
    fn an_event_inside_the_settle_window_is_skipped_as_settling() {
        let sink = Fake::new("A");
        let reg = at_home(&sink);
        let now = Instant::now();
        Locked::settle(&mut reg.locked(), "pane-1", now + placement::SETTLE);
        let list = [a(), b()];
        let (class, _) = window_moved(&mut reg.locked(), "pane-1", moved(&list, at(7.0)), now);
        assert_eq!(class, Classified::Skip(placement::SkipReason::Settling));
        assert_eq!(
            Locked::placement_of(&reg.locked(), "pane-1"),
            Some(at(100.0))
        );
        let after = now + placement::SETTLE;
        let (class, _) = window_moved(&mut reg.locked(), "pane-1", moved(&list, at(7.0)), after);
        assert_eq!(class, Classified::Person { maximized: false });
    }

    #[test]
    fn skipped_events_record_nothing() {
        use crate::windows::placement::{classify, SkipReason};
        // A `Moved` while minimized, a `Resized` in full screen, any event of a hidden window.
        for (visible, minimized, fullscreen, reason) in [
            (true, true, false, SkipReason::Minimized),
            (true, false, true, SkipReason::FullScreen),
            (false, false, false, SkipReason::Hidden),
        ] {
            let state = WindowState {
                visible,
                minimized,
                fullscreen,
            };
            assert_eq!(
                classify(state, false, false, Some(true)),
                Classified::Skip(reason)
            );
        }
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("a.md")])]);
        assert!(!person_placed(&mut reg.locked(), "pane-1", false, None));
        assert_eq!(Locked::placement_of(&reg.locked(), "pane-1"), None);
    }

    #[test]
    fn set_placement_bumps_no_version() {
        let sink = Fake::new("A");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[tab("a.md")])]);
        let version = Locked::slice_of(&reg.locked(), "pane-1").unwrap().version;
        let main_version = Locked::slice_of(&reg.locked(), MAIN_LABEL).unwrap().version;
        rec.clear();
        person_placed(&mut reg.locked(), "pane-1", false, Some(at(2.0)));
        person_placed(&mut reg.locked(), MAIN_LABEL, false, Some(at(2.0)));
        assert_eq!(Locked::slice_of(&reg.locked(), "pane-1").unwrap().version, version);
        assert_eq!(Locked::slice_of(&reg.locked(), MAIN_LABEL).unwrap().version, main_version);
        assert!(rec.fx.borrow().is_empty(), "no slice sent");
    }

    #[test]
    fn main_placement_is_written_with_no_active_profile() {
        let sink = Fake::new("A");
        let (reg, _) = reg(&sink, &[]);
        *sink.principal.lock().unwrap() = None;
        person_placed(&mut reg.locked(), MAIN_LABEL, false, Some(at(9.0)));
        flush_geometry(&reg);
        assert_eq!(main_placement(&sink.file()), Some(at(9.0)));
    }
}

#[cfg(test)]
mod restore {
    use super::bench::*;
    use super::*;
    use crate::commands::pty_viewer::RestoredLabels;
    use crate::windows::placement::fixtures::{a, b, saved};
    use crate::windows::placement::{MonitorInfo, MonitorKey, Placed};
    use crate::windows::registry::WindowSlice;
    use std::cell::RefCell;

    const P1: &str = "pane-0b8e4e2a-5b2a-4c1e-9f3a-7d6c5b4a3f21";
    const P2: &str = "pane-1c9f5f3b-6c3b-4d2f-8a4b-8e7d6c5b4a32";
    const P3: &str = "pane-2d0a6a4c-7d4c-4e3a-9b5c-9f8e7d6c5b43";

    /// [`Rec`] with the registry, to probe its lock at each host call, and a hidden `main`, so
    /// the lifecycle's background step shows when the last satellite goes.
    struct Probe<'a> {
        rec: Rec,
        reg: &'a WindowRegistry,
        locked_at: RefCell<Vec<&'static str>>,
        app_visible: RefCell<Vec<bool>>,
    }

    impl<'a> Probe<'a> {
        fn new(reg: &'a WindowRegistry) -> Self {
            Self {
                rec: Rec {
                    monitors: vec![a(), b()],
                    ..Rec::default()
                },
                reg,
                locked_at: RefCell::default(),
                app_visible: RefCell::default(),
            }
        }

        fn probe(&self, what: &'static str) {
            if self.reg.is_locked() {
                self.locked_at.borrow_mut().push(what);
            }
        }

        fn created(&self) -> Vec<String> {
            self.rec
                .fx
                .borrow()
                .iter()
                .filter_map(|f| match f {
                    Fx::Created(label) => Some(label.clone()),
                    _ => None,
                })
                .collect()
        }

        fn destroyed(&self) -> Vec<String> {
            self.rec
                .fx
                .borrow()
                .iter()
                .filter_map(|f| match f {
                    Fx::Destroyed(label) => Some(label.clone()),
                    _ => None,
                })
                .collect()
        }
    }

    impl WindowHost for Probe<'_> {
        fn send_slice(&self, slice: &WindowSlice) {
            WindowHost::send_slice(&self.rec, slice);
        }

        fn focus(&self, label: &str) {
            WindowHost::focus(&self.rec, label);
        }
    }

    impl MoveHost for Probe<'_> {
        fn send_event(&self, label: &str, event: &str, payload: Value) {
            MoveHost::send_event(&self.rec, label, event, payload);
        }

        fn window_exists(&self, label: &str) -> bool {
            MoveHost::window_exists(&self.rec, label)
        }

        fn monitors(&self) -> Vec<MonitorInfo> {
            self.probe("monitors");
            MoveHost::monitors(&self.rec)
        }

        fn window_monitor(&self, _: &str) -> Option<MonitorKey> {
            self.probe("window_monitor");
            Some(MonitorInfo::key(&b()))
        }

        fn create_window(&self, label: &str, placed: &Placed) -> Result<(), String> {
            self.probe("create_window");
            MoveHost::create_window(&self.rec, label, placed)
        }

        fn destroy_window(&self, label: &str) {
            self.probe("destroy_window");
            MoveHost::destroy_window(&self.rec, label);
        }

        fn schedule(&self, ms: u64, timer: MoveTimer) {
            MoveHost::schedule(&self.rec, ms, timer);
        }
    }

    impl LifecycleHost for Probe<'_> {
        fn main_hidden(&self) -> bool {
            true
        }

        fn hide_main(&self) {}

        fn show_main_window(&self) {}

        fn set_app_visible(&self, visible: bool) {
            self.app_visible.borrow_mut().push(visible);
        }

        fn exit(&self) {}
    }

    fn registry(sink: &Arc<Fake>) -> WindowRegistry {
        WindowRegistry::with_persist_sink(Arc::clone(sink) as Arc<dyn PersistSink>)
    }

    /// `principal`'s section with `windows`, each entry given `placement` when it has one.
    fn put(
        sink: &Fake,
        sections: &[(&str, &[(&str, Option<&str>, &[ItemKey], Option<Placement>)])],
    ) {
        let mut profiles = Map::new();
        for (principal, windows) in sections {
            let rows: Vec<(&str, Option<&str>, &[ItemKey])> =
                windows.iter().map(|(l, r, k, _)| (*l, *r, *k)).collect();
            let mut section = section(&rows, &[]);
            for (i, (_, _, _, placement)) in windows.iter().enumerate() {
                if let Some(placement) = placement {
                    section["windows"][i]["placement"] = serde_json::to_value(placement).unwrap();
                }
            }
            profiles.insert((*principal).to_owned(), section);
        }
        sink.put(WINDOWS_FILE, &file_of(0, Value::Object(profiles)));
    }

    fn home(x: f64) -> Placement {
        saved(&b(), x, 50.0, 1000.0, 700.0, false)
    }

    fn slice(reg: &WindowRegistry, label: &str) -> WindowSlice {
        reg.get_slice(MAIN_LABEL, label).unwrap()
    }

    /// Boot with tiles on, then `main`'s first `window_ready` and the builds it starts.
    fn boot_and_build(host: &Probe<'_>, reg: &WindowRegistry) {
        boot(host, reg, true);
        moves::window_ready(host, reg, MAIN_LABEL).unwrap();
        build_restored(host, reg);
    }

    #[test]
    fn two_satellites_restore_under_their_labels_with_items_and_layout() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[(
                "A",
                &[
                    (P1, Some("layout-1"), &[tab("a.md")], Some(home(100.0))),
                    (P2, None, &[tab("b.md"), key("workspace", "ws-1")], None),
                ],
            )],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        let one = slice(&reg, P1);
        assert_eq!(one.items, vec![tab("a.md")]);
        assert_eq!(one.layout_ref.as_deref(), Some("layout-1"));
        assert!(one.pending, "pending until the window sends window_ready");
        assert_eq!(
            slice(&reg, P2).items,
            vec![tab("b.md"), key("workspace", "ws-1")]
        );
        assert_eq!(reg.owner(&tab("a.md")), P1);
        assert_eq!(
            Locked::placement_of(&reg.locked(), P1),
            Some(home(100.0)),
            "the saved home is the entry's placement"
        );
        let owners = slice(&reg, MAIN_LABEL).owners;
        assert_eq!(owners[&ItemKey::canonical(&tab("a.md"))], P1);
        let file = sink.file();
        assert!(returning(&file, "A").is_empty(), "nothing returns to main");
        assert_eq!(held(&file, "A")[P1], vec![tab("a.md")]);
        assert!(host.created().is_empty(), "no build before main's window_ready");
    }

    #[test]
    fn an_empty_entry_is_dropped() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[(
                "A",
                &[(P1, None, &[tab("a.md")], None), (P2, Some("layout-2"), &[], None)],
            )],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        assert!(!Locked::has_window(&reg.locked(), P2));
        assert!(!held(&sink.file(), "A").contains_key(P2));
        assert!(Locked::has_window(&reg.locked(), P1));
    }

    #[test]
    fn another_profile_s_section_is_untouched_at_boot() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[
                ("A", &[(P1, None, &[tab("a.md")], None)]),
                ("B", &[(P2, None, &[tab("b.md")], Some(home(7.0)))]),
            ],
        );
        let before = sink.file()["profiles"]["B"].clone();
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(sink.file()["profiles"]["B"], before);
        assert!(!Locked::has_window(&reg.locked(), P2));
        assert_eq!(host.created(), vec![P1.to_owned()]);
    }

    #[test]
    fn restore_refuses_main_label() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(MAIN_LABEL, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(Locked::window_labels(&reg.locked()), vec![MAIN_LABEL]);
        assert_eq!(returning(&sink.file(), "A"), vec![tab("a.md")]);
        assert_eq!(reg.owner(&tab("a.md")), MAIN_LABEL);
        assert!(host.created().is_empty());
    }

    #[test]
    fn restore_refuses_malformed_label() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[(
                "A",
                &[
                    ("pane-1", None, &[tab("a.md")], None),
                    ("dashboard", None, &[tab("b.md")], None),
                ],
            )],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(Locked::window_labels(&reg.locked()), vec![MAIN_LABEL]);
        assert_eq!(
            returning(&sink.file(), "A"),
            vec![tab("a.md"), tab("b.md")]
        );
        assert!(held(&sink.file(), "A").is_empty(), "the emptied entries are dropped");
    }

    #[test]
    fn builds_start_at_main_s_window_ready_each_at_place_with_its_own_timeout() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[(
                "A",
                &[
                    (P1, None, &[tab("a.md")], Some(home(100.0))),
                    (P2, None, &[tab("b.md")], None),
                    (P3, None, &[tab("c.md")], Some(home(300.0))),
                ],
            )],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert_eq!(host.created(), vec![P1, P2, P3]);
        let monitors = [a(), b()];
        let anchor = || Anchor::Monitor(Some(MonitorInfo::key(&b())));
        let expected = |saved: Option<Placement>| {
            placement::place(saved.as_ref(), anchor(), &monitors, CoordSpace::native())
        };
        assert_eq!(
            *host.rec.placed.borrow(),
            vec![
                (P1.to_owned(), expected(Some(home(100.0)))),
                (P2.to_owned(), expected(None)),
                (P3.to_owned(), expected(Some(home(300.0)))),
            ]
        );
        assert_eq!(
            *host.rec.timers.borrow(),
            vec![
                MoveTimer::Restore(P1.to_owned()),
                MoveTimer::Restore(P2.to_owned()),
                MoveTimer::Restore(P3.to_owned()),
            ]
        );
        // A second ready of `main` (a reload) builds nothing again.
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert_eq!(host.created().len(), 3);
    }

    #[test]
    fn the_lock_is_free_at_each_monitor_read_and_window_build() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[("A", &[(P1, None, &[tab("a.md")], None), (P2, None, &[tab("b.md")], None)])],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        host.rec.fail_create.borrow_mut().insert(P2.to_owned());
        boot_and_build(&host, &reg);
        restore_timed_out(&host, &reg, P1);
        assert_eq!(host.destroyed(), vec![P2.to_owned(), P1.to_owned()]);
        assert!(host.locked_at.borrow().is_empty(), "{:?}", host.locked_at.borrow());
    }

    #[test]
    fn a_window_that_fails_to_build_returns_its_items_as_failed_restore() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], Some(home(100.0)))])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        host.rec.fail_create.borrow_mut().insert(P1.to_owned());
        boot_and_build(&host, &reg);
        assert!(!Locked::has_window(&reg.locked(), P1));
        assert_eq!(reg.owner(&tab("a.md")), MAIN_LABEL);
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![tab("a.md")], "journaled");
        assert!(!held(&file, "A").contains_key(P1), "the entry goes after the journal");
        let returned = host.rec.returned();
        assert_eq!(returned.len(), 1);
        assert_eq!(returned[0]["reason"], "failed_restore");
        assert_eq!(host.destroyed(), vec![P1.to_owned()]);
        assert!(
            host.app_visible.borrow().is_empty(),
            "main has not shown yet: the app does not background"
        );
        assert!(RestoredLabels::labels(&reg).is_empty());
        assert!(host.rec.timers.borrow().is_empty());
    }

    #[test]
    fn a_restore_that_fails_after_main_has_shown_backgrounds_the_app() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        main_state_applied(&host, &reg);
        reg.set_shown(&host, MAIN_LABEL, true).unwrap();
        restore_timed_out(&host, &reg, P1);
        assert_eq!(host.destroyed(), vec![P1.to_owned()]);
        assert_eq!(*host.app_visible.borrow(), vec![false], "on_satellite_removed ran");
    }

    #[test]
    fn a_restore_timing_out_before_main_has_shown_does_not_background_the_app() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        main_state_applied(&host, &reg);
        restore_timed_out(&host, &reg, P1);
        assert_eq!(host.destroyed(), vec![P1.to_owned()]);
        assert!(
            host.app_visible.borrow().is_empty(),
            "main is hidden because it has not shown yet, not because the person hid it"
        );
        assert!(!Locked::main_shown(&reg.locked()));
    }

    #[test]
    fn a_seeded_window_removed_before_its_build_is_not_built() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        let mut locked = reg.locked();
        returns::return_and_remove_locked(
            &host,
            &mut locked,
            &[P1.to_owned()],
            ReturnReason::Close,
        );
        assert!(!Locked::is_restoring(&locked, P1), "its restore state goes with it");
        drop(locked);
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert!(host.created().is_empty(), "no window without an entry");
        assert!(host.rec.timers.borrow().is_empty());
        assert_eq!(reg.owner(&tab("a.md")), MAIN_LABEL);
    }

    #[test]
    fn a_restore_failing_after_its_entry_went_still_destroys_the_window() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(host.created(), vec![P1.to_owned()]);
        let mut locked = reg.locked();
        returns::return_and_remove_locked(
            &host,
            &mut locked,
            &[P1.to_owned()],
            ReturnReason::Close,
        );
        drop(locked);
        fail_restore(&host, &reg, P1);
        assert_eq!(host.destroyed(), vec![P1.to_owned()]);
        assert!(RestoredLabels::labels(&reg).is_empty());
    }

    #[test]
    fn restore_refuses_duplicate_label() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[("A", &[(P1, None, &[tab("a.md")], None), (P1, None, &[tab("b.md")], None)])],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(host.created(), vec![P1.to_owned()]);
        assert_eq!(slice(&reg, P1).items, vec![tab("a.md")]);
        assert_eq!(reg.owner(&tab("b.md")), MAIN_LABEL);
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![tab("b.md")], "the second entry's items return");
        assert_eq!(file["profiles"]["A"]["windows"].as_array().unwrap().len(), 1);
        moves::window_ready(&host, &reg, P1).unwrap();
        quit_write(&reg);
        let file = sink.file();
        assert_eq!(held(&file, "A")[P1], vec![tab("a.md")]);
        assert_eq!(returning(&file, "A"), vec![tab("b.md")], "they survive the quit rewrite");
    }

    #[test]
    fn a_built_but_silent_window_times_out_as_failed_restore() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(host.created(), vec![P1.to_owned()]);
        restore_timed_out(&host, &reg, P1);
        assert!(!Locked::has_window(&reg.locked(), P1));
        assert_eq!(returning(&sink.file(), "A"), vec![tab("a.md")]);
        assert_eq!(host.rec.returned()[0]["reason"], "failed_restore");
        assert_eq!(host.destroyed(), vec![P1.to_owned()]);
        assert!(host.app_visible.borrow().is_empty());
        assert!(RestoredLabels::labels(&reg).is_empty());
    }

    #[test]
    fn a_window_that_sends_window_ready_does_not_time_out() {
        let sink = Fake::new("A");
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        moves::window_ready(&host, &reg, P1).unwrap();
        assert!(!slice(&reg, P1).pending);
        restore_timed_out(&host, &reg, P1);
        assert!(Locked::has_window(&reg.locked(), P1));
        assert!(host.destroyed().is_empty());
        assert_eq!(reg.owner(&tab("a.md")), P1);
    }

    #[test]
    fn restored_labels_hold_the_seeded_from_step_2_minus_the_failed() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[("A", &[(P1, None, &[tab("a.md")], None), (P2, None, &[tab("b.md")], None)])],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        host.rec.fail_create.borrow_mut().insert(P2.to_owned());
        boot(&host, &reg, true);
        // A host connect between step 2 and the builds keeps both seeded viewers.
        assert_eq!(RestoredLabels::labels(&reg), vec![P1.to_owned(), P2.to_owned()]);
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert_eq!(RestoredLabels::labels(&reg), vec![P1.to_owned()]);
        moves::window_ready(&host, &reg, P1).unwrap();
        assert!(RestoredLabels::labels(&reg).is_empty(), "a ready window is an open one");
    }

    #[test]
    fn a_switch_restores_the_new_profile_at_main_s_next_window_ready() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[
                ("A", &[]),
                ("B", &[(P2, Some("layout-b"), &[tab("b.md")], Some(home(7.0)))]),
            ],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        *sink.principal.lock().unwrap() = Some(Principal::from("B"));
        restore_active_section(&host, &reg, true);
        assert_eq!(slice(&reg, P2).items, vec![tab("b.md")]);
        assert!(host.created().is_empty(), "built at main's next window_ready");
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert_eq!(host.created(), vec![P2.to_owned()]);
        moves::window_ready(&host, &reg, P2).unwrap();
        quit_write(&reg);
        let file = sink.file();
        assert_eq!(held(&file, "B")[P2], vec![tab("b.md")]);
        assert_eq!(
            serde_json::from_value::<Placement>(
                file["profiles"]["B"]["windows"][0]["placement"].clone()
            )
            .unwrap(),
            home(7.0)
        );
    }

    #[test]
    fn a_first_pick_with_no_earlier_active_profile_restores_and_builds() {
        let sink = Fake::new("A");
        *sink.principal.lock().unwrap() = None;
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        assert!(!Locked::has_window(&reg.locked(), P1), "no profile, nothing restored");
        *sink.principal.lock().unwrap() = Some(Principal::from("A"));
        restore_active_section(&host, &reg, true);
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert_eq!(host.created(), vec![P1.to_owned()]);
    }

    #[test]
    fn a_seeded_add_satellite_succeeds_during_the_switch_freeze() {
        let sink = Fake::new("B");
        put(&sink, &[("B", &[(P1, None, &[tab("a.md")], None)])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        Locked::freeze_membership(&mut reg.locked(), Frozen::Switch);
        restore_active_section(&host, &reg, true);
        assert!(Locked::has_window(&reg.locked(), P1));
    }

    #[test]
    fn an_error_in_steps_1_2_does_not_fail_the_switch_and_seeds_nothing() {
        let sink = Fake::new("A");
        // The empty entry is dropped while seeding, so seeding has a write to fail.
        put(
            &sink,
            &[("B", &[(P1, None, &[tab("a.md")], None), (P2, None, &[], None)])],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        *sink.principal.lock().unwrap() = Some(Principal::from("B"));
        *sink.fail_writes.lock().unwrap() = true;
        restore_active_section(&host, &reg, true);
        assert_eq!(Locked::window_labels(&reg.locked()), vec![MAIN_LABEL]);
        assert_eq!(reg.owner(&tab("a.md")), MAIN_LABEL, "taken out of the seeded entry");
        assert!(RestoredLabels::labels(&reg).is_empty());
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert!(host.created().is_empty(), "nothing opens twice");
        // The file still holds the section as it was, for the next try.
        assert_eq!(held(&sink.file(), "B")[P1], vec![tab("a.md")]);
    }

    #[test]
    fn a_failed_seed_write_falls_back_to_boot_return_once_writes_work() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[("B", &[(P1, None, &[tab("a.md")], None), (P2, None, &[], None)])],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        *sink.principal.lock().unwrap() = Some(Principal::from("B"));
        // The seeding write fails; the boot_return after it works.
        *sink.fail_next.lock().unwrap() = 1;
        restore_active_section(&host, &reg, true);
        assert_eq!(*sink.fail_next.lock().unwrap(), 0);
        assert_eq!(Locked::window_labels(&reg.locked()), vec![MAIN_LABEL]);
        let file = sink.file();
        assert_eq!(returning(&file, "B"), vec![tab("a.md")], "the fallback returned it");
        assert!(held(&file, "B")[P1].is_empty());
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert!(host.created().is_empty());
    }

    #[test]
    fn a_window_rescued_at_first_boot_comes_back_at_the_same_home() {
        let sink = Fake::new("A");
        // A home on "DELL" at a position no monitor has: a name match, so a rescue.
        let mut moved = home(100.0);
        moved.monitor_key.position = tauri::PhysicalPosition::new(5000, 0);
        put(&sink, &[("A", &[(P1, None, &[tab("a.md")], Some(moved.clone()))])]);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        moves::window_ready(&host, &reg, P1).unwrap();
        quit_write(&reg);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(host.created(), vec![P1.to_owned()]);
        assert_eq!(Locked::placement_of(&reg.locked(), P1), Some(moved.clone()));
        let entry = &sink.file()["profiles"]["A"]["windows"][0];
        assert_eq!(entry["placement"], serde_json::to_value(&moved).unwrap(), "home kept");
    }

    #[test]
    fn tiles_off_runs_boot_return() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[("A", &[(P1, Some("layout-1"), &[tab("a.md")], Some(home(100.0)))])],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, false);
        moves::window_ready(&host, &reg, MAIN_LABEL).unwrap();
        build_restored(&host, &reg);
        assert_eq!(Locked::window_labels(&reg.locked()), vec![MAIN_LABEL]);
        assert!(host.created().is_empty());
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![tab("a.md")]);
        assert_eq!(held(&file, "A")[P1], Vec::<ItemKey>::new(), "emptied, kept until a rewrite");
        // The switch with tiles off is the same rule.
        *sink.principal.lock().unwrap() = Some(Principal::from("B"));
        put(&sink, &[("B", &[(P2, None, &[tab("b.md")], None)])]);
        restore_active_section(&host, &reg, false);
        assert_eq!(returning(&sink.file(), "B"), vec![tab("b.md")]);
        assert!(!Locked::has_window(&reg.locked(), P2));
    }

    #[test]
    fn close_then_quit_then_boot_does_not_restore_and_quit_with_one_open_does() {
        let sink = Fake::new("A");
        put(
            &sink,
            &[("A", &[(P1, None, &[tab("a.md")], None), (P2, None, &[tab("b.md")], None)])],
        );
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        moves::window_ready(&host, &reg, P1).unwrap();
        moves::window_ready(&host, &reg, P2).unwrap();
        // P1 closes: its item returns and its entry goes.
        let mut locked = reg.locked();
        returns::return_and_remove_locked(
            &host,
            &mut locked,
            &[P1.to_owned()],
            ReturnReason::Close,
        );
        drop(locked);
        quit_write(&reg);
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot_and_build(&host, &reg);
        assert_eq!(host.created(), vec![P2.to_owned()]);
        assert!(!Locked::has_window(&reg.locked(), P1));
    }

    #[test]
    fn main_boot_flag_off() {
        let sink = Fake::new("A");
        let mut file = file_of(0, serde_json::json!({}));
        file["mainPlacement"] = serde_json::to_value(home(40.0)).unwrap();
        sink.put(WINDOWS_FILE, &file);
        for tiles_on in [false, true] {
            let reg = registry(&sink);
            let host = Probe::new(&reg);
            boot(&host, &reg, tiles_on);
            let saved = Locked::placement_of(&reg.locked(), MAIN_LABEL);
            assert_eq!(saved, Some(home(40.0)), "tiles {tiles_on}");
            let placed = placement::main_placed(saved.as_ref(), &[a(), b()], CoordSpace::Points);
            assert_eq!(placed.home, Some(home(40.0)));
        }
    }

    #[test]
    fn a_first_run_writes_no_main_placement() {
        let sink = Fake::new("A");
        let reg = registry(&sink);
        let host = Probe::new(&reg);
        boot(&host, &reg, true);
        let placed = placement::main_placed(
            Locked::placement_of(&reg.locked(), MAIN_LABEL).as_ref(),
            &[a(), b()],
            CoordSpace::Points,
        );
        assert!(!placed.record, "apply_placement records nothing");
        quit_write(&reg);
        let file = sink
            .bytes(WINDOWS_FILE)
            .map_or(Value::Null, |bytes| serde_json::from_slice(&bytes).unwrap());
        assert!(file.get("mainPlacement").is_none());
    }
}

#[cfg(test)]
#[path = "persist_window_state_tests.rs"]
mod window_state;
