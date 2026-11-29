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
//!   (each entry stays, emptied); `window_main_state_applied` sends `returning` to `main`
//!   through `return_by_kind(.., Boot)`, on every call. Other profiles' sections are left as
//!   they are, and a section whose profile is gone is dropped with a notice.
//! - **Quit.** [`quit_freeze`] freezes membership and aborts every move, [`quit_flush_step`]
//!   asks the windows to flush under one 500 ms cap, and [`quit_write`] writes the satellites
//!   from the registry in the drain's last hook.
//!
//! Calls on this file's types and the sink are written as paths (`PersistSink::principal(..)`)
//! so `explicit_sync_unattended_writer_guard`'s call graph resolves them.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::domain::Principal;

use super::item_key::ItemKey;
use super::label::MAIN_LABEL;
use super::moves::{self, MoveHost};
use super::registry::{Frozen, Locked, SatelliteRecord, WindowRegistry};
use super::returns::{self, ReturnReason};

/// The schema this build writes. A newer file keeps its own.
pub const SCHEMA_VERSION: u64 = 1;

const WINDOWS_FILE: &str = "windows.json";
const WINDOWS_BAK: &str = "windows.json.bak";
/// The tmp names `write_tmp_plain_fsync_rename` stages the file and `.bak` under.
const WINDOWS_TMP_PREFIXES: [&str; 2] = ["windows.json.tmp.", "windows.json.bak.tmp."];
const SATELLITE_KIND: &str = "satellite";

/// To each window at quit: flush, then answer `app:quit-flush-ack`.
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
    /// `null` until a later story sets it.
    #[serde(default)]
    pub bounds: Value,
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
        extras: Map::new(),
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
    for section in file.profiles.values_mut() {
        if let Slot::Read(section) = section {
            dedupe_layout_refs(section);
        }
    }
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
            if !BTreeSet::insert(&mut seen, layout.clone()) {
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
    f: impl FnOnce(&mut ProfileSection, &mut u64) -> bool,
) -> io::Result<bool> {
    let Some(dir) = PersistSink::state_dir(sink) else {
        return Ok(false);
    };
    let (mut file, source) = read_windows_file(&dir);
    // Only boot recovers: a write that started from `.bak` or an empty file would undo the
    // last change and drop the other profiles' sections.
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
    if !f(section, &mut file.journal_seq) {
        return Ok(false);
    }
    file.schema_version = u64::max(file.schema_version, SCHEMA_VERSION);
    write_windows_file(sink, &dir, &file)?;
    Ok(true)
}

/// One section write keyed by an explicit principal; every other section is copied through.
/// Call under the registry's lock.
// The team rename's rekey and the returning journal's writers call it.
#[cfg_attr(not(test), allow(dead_code))]
pub fn write_section(
    sink: &dyn PersistSink,
    principal: &Principal,
    f: impl FnOnce(&mut ProfileSection),
) -> io::Result<()> {
    update_section(sink, principal, |section, _| {
        f(section);
        true
    })
    .map(|_| ())
}

// ── Boot ─────────────────────────────────────────────────────────────────────────────────

/// Moves every item of `section`'s window entries under its `returning`, each with the next
/// seq, keeping each entry with `items: []` (a key already returning is not added twice). A
/// key that did not parse stays in its entry. Returns how many keys moved.
fn return_section(section: &mut ProfileSection, seq: &mut u64) -> usize {
    let mut returning: BTreeSet<ItemKey> =
        Iterator::collect(section.returning.iter().filter_map(|r| match r {
            Slot::Read(r) => Some(r.key.clone()),
            Slot::Raw(_) => None,
        }));
    let mut moved = 0;
    for window in &mut section.windows {
        let Slot::Read(window) = window else {
            continue;
        };
        let (keys, raw): (Vec<_>, Vec<_>) =
            Iterator::partition(std::mem::take(&mut window.items).into_iter(), |k| {
                matches!(k, Slot::Read(_))
            });
        window.items = raw;
        for key in keys {
            let Slot::Read(key) = key else { continue };
            moved += 1;
            if BTreeSet::insert(&mut returning, key.clone()) {
                *seq += 1;
                Vec::push(
                    &mut section.returning,
                    Slot::Read(ReturningEntry {
                        seq: *seq,
                        key,
                        extras: Map::new(),
                    }),
                );
            }
        }
    }
    moved
}

/// Moves every satellite item of `principal`'s section under its `returning`, in one write.
/// The profile switch calls it for the new section. Call under the registry's lock.
pub fn boot_return(sink: &dyn PersistSink, principal: &Principal) -> io::Result<usize> {
    let mut moved = 0;
    update_section(sink, principal, |section, seq| {
        moved = return_section(section, seq);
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
/// it must), drops the sections of profiles that are gone, and moves the active section's
/// items under its `returning`, in one write. Until windows are restored at launch this runs
/// with tiles on or off. With no active profile it returns nothing and writes only a
/// recovery, unchanged, so the session's writes start from a file that parses. A newer
/// build's file or a read error is left alone: nothing is returned or written.
pub fn boot(registry: &WindowRegistry) {
    let mut locked = WindowRegistry::locked(registry);
    boot_locked(&mut locked);
}

fn boot_locked(locked: &mut Locked<'_>) {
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
    if let Some(Slot::Read(section)) = file.profiles.get_mut(Principal::as_str(&principal)) {
        changed |= return_section(section, &mut file.journal_seq) > 0;
    }
    if changed {
        file.schema_version = u64::max(file.schema_version, SCHEMA_VERSION);
        if let Err(e) = write_windows_file(sink, &dir, &file) {
            log::warn!(target: "windows", "boot write failed: {e}");
        }
    }
}

// ── Main's state applied: the re-send ────────────────────────────────────────────────────

/// The answer to `window_main_state_applied`: notices for `main` to show, each once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MainStateApplied {
    pub notices: Vec<String>,
}

/// `main` has applied its persisted state (or failed to). Clears a profile switch's freeze,
/// then sends the active section's `returning` to `main` as one `window:items-returned
/// {reason: boot}`, every call; a key a satellite holds now is not sent. Writes nothing.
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
    let (file, _) = read_windows_file(&dir);
    let keys: Vec<ItemKey> = match file.profiles.get(Principal::as_str(&principal)) {
        Some(Slot::Read(section)) => Iterator::collect(
            section
                .returning
                .iter()
                .filter_map(|r| match r {
                    Slot::Read(r) => Some(r.key.clone()),
                    Slot::Raw(_) => None,
                })
                .filter(|k| Locked::item_owner(&locked, k) == MAIN_LABEL),
        ),
        _ => Vec::new(),
    };
    if !Vec::is_empty(&keys) {
        returns::return_by_kind_locked(host, &mut locked, &keys, ReturnReason::Boot);
    }
    MainStateApplied { notices }
}

// ── Quit ─────────────────────────────────────────────────────────────────────────────────

/// The first step of the one quit order, before `app:quit-flush`: under one lock, freezes
/// membership for the quit and aborts every move in flight (`quit`), then destroys the
/// half-made windows once the lock is released. Returns the labels the flush step asks: in
/// this release `main` only; the satellites join when they answer the flush.
pub fn quit_freeze(host: &impl MoveHost, registry: &WindowRegistry) -> Vec<String> {
    let mut locked = WindowRegistry::locked(registry);
    Locked::freeze_membership(&mut locked, Frozen::Quit);
    let destroy = moves::abort_all_moves_locked(&mut locked, host, "quit");
    drop(locked);
    for label in destroy {
        MoveHost::destroy_window(host, &label);
    }
    vec![MAIN_LABEL.to_owned()]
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
                } else if window_kind(&w) == PersistedKind::Unknown || !Vec::is_empty(&w.items) {
                    Vec::push(&mut kept, Slot::Read(w));
                }
            }
            raw => Vec::push(&mut kept, raw),
        }
    }
    for s in satellites {
        let prior = BTreeMap::remove(&mut old, &s.label);
        let (bounds, extras, raw_items) = match prior {
            Some(p) => (
                p.bounds,
                p.extras,
                Iterator::collect::<Vec<_>>(
                    p.items.into_iter().filter(|k| matches!(k, Slot::Raw(_))),
                ),
            ),
            None => (Value::Null, Map::new(), Vec::new()),
        };
        let mut items: Vec<Slot<ItemKey>> =
            Iterator::collect(s.items.iter().cloned().map(Slot::Read));
        Vec::extend(&mut items, raw_items);
        Vec::push(
            &mut section.windows,
            Slot::Read(PersistedWindow {
                label: s.label.clone(),
                kind: SATELLITE_KIND.to_owned(),
                layout_ref: s.layout_ref.clone(),
                items,
                bounds,
                extras,
            }),
        );
    }
    Vec::extend(&mut section.windows, kept);
}

/// The quit write, in the drain's last hook: the active section's windows from the registry,
/// `returning` as it is, logged with its duration. With no active profile it writes nothing.
pub fn quit_write(registry: &WindowRegistry) {
    let started = std::time::Instant::now();
    let locked = WindowRegistry::locked(registry);
    let sink = Locked::sink(&locked);
    let Some(principal) = PersistSink::principal(&*sink) else {
        log::info!(target: "windows", "no active profile: quit writes nothing");
        return;
    };
    let satellites = Locked::satellite_records(&locked);
    let outcome = update_section(&*sink, &principal, |section, _| {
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

#[cfg(test)]
mod bench {
    use super::*;
    use crate::windows::moves::MoveTimer;
    use crate::windows::registry::{WindowHost, WindowSlice};
    use std::cell::RefCell;
    use std::sync::Mutex;

    /// A sink over a temp dir that can fail a write, have no principal, die at a kill point
    /// (every later write fails, as after a crash) or stage the tmp and die before the rename.
    pub struct Fake {
        pub dir: Arc<tempfile::TempDir>,
        pub principal: Mutex<Option<Principal>>,
        pub known: Mutex<Option<Vec<Principal>>>,
        pub fail_writes: Mutex<bool>,
        pub kill_at: Mutex<Option<KillPoint>>,
        pub stage_then_die: Mutex<bool>,
        pub dead: Mutex<bool>,
        pub writes: Mutex<Vec<PathBuf>>,
    }

    impl Fake {
        pub fn new(principal: &str) -> Arc<Self> {
            Self::in_dir(Arc::new(tempfile::tempdir().unwrap()), principal)
        }

        pub fn in_dir(dir: Arc<tempfile::TempDir>, principal: &str) -> Arc<Self> {
            Arc::new(Self {
                dir,
                principal: Mutex::new(Some(Principal::from(principal))),
                known: Mutex::new(None),
                fail_writes: Mutex::new(false),
                kill_at: Mutex::new(None),
                stage_then_die: Mutex::new(false),
                dead: Mutex::new(false),
                writes: Mutex::new(Vec::new()),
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

        pub fn put_raw(&self, name: &str, bytes: &[u8]) {
            std::fs::write(self.path(name), bytes).unwrap();
        }

        pub fn write_count(&self) -> usize {
            self.writes.lock().unwrap().len()
        }
    }

    impl PersistSink for Fake {
        fn state_dir(&self) -> Option<PathBuf> {
            Some(self.dir.path().to_path_buf())
        }

        fn principal(&self) -> Option<Principal> {
            self.principal.lock().unwrap().clone()
        }

        fn write(&self, dest: &Path, bytes: &[u8]) -> io::Result<()> {
            if *self.dead.lock().unwrap() || *self.fail_writes.lock().unwrap() {
                return Err(io::Error::other("injected write failure"));
            }
            if *self.stage_then_die.lock().unwrap() {
                let mut tmp = dest.as_os_str().to_owned();
                tmp.push(".tmp.00000000deadbeef");
                std::fs::write(&tmp, bytes)?;
                *self.dead.lock().unwrap() = true;
                return Err(io::Error::other("killed between stage and rename"));
            }
            self.writes.lock().unwrap().push(dest.to_path_buf());
            crate::content_engine::atomic_io::write_tmp_plain_fsync_rename(dest, bytes)
                .map_err(|e| io::Error::other(e.to_string()))
        }

        fn kill_point(&self, point: KillPoint) {
            if *self.kill_at.lock().unwrap() == Some(point) {
                *self.dead.lock().unwrap() = true;
            }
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

    impl MoveHost for Rec {
        fn send_event(&self, label: &str, event: &str, payload: Value) {
            self.fx
                .borrow_mut()
                .push(Fx::Event(label.to_owned(), event.to_owned(), payload));
        }

        fn window_exists(&self, _: &str) -> bool {
            true
        }

        fn create_window(&self, label: &str) -> Result<(), String> {
            self.fx.borrow_mut().push(Fx::Created(label.to_owned()));
            Ok(())
        }

        fn destroy_window(&self, label: &str) {
            self.fx.borrow_mut().push(Fx::Destroyed(label.to_owned()));
        }

        fn schedule(&self, _: u64, _: MoveTimer) {}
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
        boot(&reg);
        let applied = main_state_applied(&rec, &reg);
        (reg, rec, applied)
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
            BTreeSet::from(["label", "kind", "layoutRef", "items", "bounds"]),
            "no Layout fields"
        );
    }

    #[test]
    fn bak_is_written_from_a_current_file_that_parsed() {
        let sink = Fake::new("A");
        a_file_with_one_satellite(&sink);
        let before = sink.bytes(WINDOWS_FILE).unwrap();
        let (reg, _) = reg(&sink, &[]);
        boot(&reg);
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
        boot(&reg);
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

    fn a_mid_session_write(sink: &Arc<Fake>) -> io::Result<()> {
        write_section(&**sink, &Principal::from("A"), |section| {
            section
                .windows
                .push(Slot::Raw(serde_json::json!({ "label": "pane-x" })));
        })
    }

    #[test]
    fn a_mid_session_read_error_aborts_the_write() {
        let (sink, _reg, good) = booted_with_two_profiles();
        std::fs::remove_file(sink.path(WINDOWS_FILE)).unwrap();
        std::fs::create_dir(sink.path(WINDOWS_FILE)).unwrap();
        assert!(a_mid_session_write(&sink).is_err());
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
        let (sink, _reg, good) = booted_with_two_profiles();
        sink.put_raw(WINDOWS_FILE, b"{ not json");
        assert!(a_mid_session_write(&sink).is_err());
        assert_eq!(sink.write_count(), 0);
        assert_eq!(sink.bytes(WINDOWS_FILE), Some(b"{ not json".to_vec()));
        assert_eq!(sink.bytes(WINDOWS_BAK), Some(good));
    }

    #[test]
    fn a_mid_session_bak_only_aborts_the_write_and_the_next_boot_recovers() {
        let (sink, _reg, good) = booted_with_two_profiles();
        std::fs::remove_file(sink.path(WINDOWS_FILE)).unwrap();
        assert!(a_mid_session_write(&sink).is_err());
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
        boot(&reg);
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
            boot(&reg);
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
        boot(&reg);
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
        write_section(&*sink, &Principal::from("A"), |s| {
            s.extras.insert("note".into(), Value::from("x"));
        })
        .unwrap();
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
            write_section(&*sink, &Principal::from("A"), |_| {}).is_err(),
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
        assert_eq!(quit_freeze(&rec, &reg), vec![MAIN_LABEL.to_owned()]);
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
                reason: moves::reason::FROZEN.to_owned()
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
        boot(&reg);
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
        boot(&reg);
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
        boot(&reg);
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
