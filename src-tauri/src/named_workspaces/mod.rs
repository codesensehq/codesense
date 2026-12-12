// SPDX-License-Identifier: MIT
//! Saved named workspaces: the `named-workspaces/` folder in the app data folder, one file per
//! workspace a person or an agent saved, so a save writes that workspace's file alone however
//! many there are. Local app state, never the context repo. The window's named-workspaces slice
//! owns the records; these commands only list, put and delete them, each write atomic (temp file
//! plus rename). The old single `named-workspaces.json` is split into the folder once, on first
//! use, and kept beside it as `named-workspaces.json.bak`.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::commands::async_helpers::await_blocking;
use crate::shared::json_io::{read_json, write_json_atomic, JsonIoError};

/// The old single file, read once to split it into [`DIR_NAME`].
const FILE_NAME: &str = "named-workspaces.json";
/// What the old file becomes once it is split: kept, never read again.
const BACKUP_NAME: &str = "named-workspaces.json.bak";
/// One file per workspace.
const DIR_NAME: &str = "named-workspaces";

/// The Foreman workspace's id, shared with the window (`src/shared/lib/foreman-workspace.json`).
const FOREMAN_WORKSPACE_JSON: &str = include_str!("../../../src/shared/lib/foreman-workspace.json");

#[derive(Deserialize)]
struct ForemanWorkspace {
    id: String,
}

/// The id of the Foreman workspace, which can't be deleted.
fn foreman_workspace_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    OnceLock::get_or_init(&ID, || {
        let parsed: ForemanWorkspace = serde_json::from_str(FOREMAN_WORKSPACE_JSON)
            .expect("foreman-workspace.json holds the Foreman workspace's id");
        parsed.id
    })
}

/// Serialises writes (and the split), so two saves of one workspace never share a temp file.
static FILE_LOCK: Mutex<()> = Mutex::new(());

/// Who made a workspace: `"person"`, or `{agentSession}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CreatedBy {
    Agent {
        #[serde(rename = "agentSession")]
        agent_session: String,
    },
    Tag(String),
}

/// An agent tab a saved workspace relaunches on reopen. Read through [`SavedAgentOnDisk`], so a
/// record saved before agents kept their resume args still resumes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "SavedAgentOnDisk")]
pub struct SavedAgent {
    pub agent_key: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    /// The args that resume its CLI's conversation on relaunch, from its CLI's descriptor
    /// (`dashboard_agent_tab_resumes`), so it resumes even after its tab closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_args: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tile_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launched_here: Option<bool>,
}

/// A saved agent as its file holds it. A record saved before agents kept their resume args named
/// a Claude agent's conversation as `cliSessionId`, which it relaunched with `--resume <id>`: it
/// is read into those args, never written back.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedAgentOnDisk {
    agent_key: String,
    cwd: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    handle: Option<String>,
    #[serde(default)]
    resume_args: Option<Vec<String>>,
    #[serde(default)]
    tile_key: Option<String>,
    #[serde(default)]
    launched_here: Option<bool>,
    #[serde(default)]
    cli_session_id: Option<String>,
}

impl From<SavedAgentOnDisk> for SavedAgent {
    fn from(on_disk: SavedAgentOnDisk) -> Self {
        // Only Claude was resumed by that id; args the record already kept win.
        let claude = Iterator::next(&mut str::rsplit(&on_disk.agent_key, '/')) == Some("claude");
        let legacy = Option::map(Option::filter(on_disk.cli_session_id, |_| claude), |id| {
            vec!["--resume".into(), id]
        });
        Self {
            agent_key: on_disk.agent_key,
            cwd: on_disk.cwd,
            name: on_disk.name,
            session_id: on_disk.session_id,
            handle: on_disk.handle,
            resume_args: Option::or(on_disk.resume_args, legacy),
            tile_key: on_disk.tile_key,
            launched_here: on_disk.launched_here,
        }
    }
}

/// The tile tabs joined to a saved workspace's tile, in order, and the one it shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedTabs {
    pub keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<String>,
}

/// One saved workspace, as the window's slice sends it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWorkspace {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_id: Option<String>,
    pub created_at_ms: u64,
    pub saved_at_ms: u64,
    pub last_opened_at_ms: u64,
    pub created_by: CreatedBy,
    #[serde(default)]
    pub agents: Vec<SavedAgent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tabs: Option<SavedTabs>,
}

/// The old single file's shape.
#[derive(Debug, Default, Serialize, Deserialize)]
struct File {
    version: u32,
    workspaces: Vec<SavedWorkspace>,
}

fn file_in(dir: &Path) -> PathBuf {
    Path::join(dir, FILE_NAME)
}

fn store_in(dir: &Path) -> PathBuf {
    Path::join(dir, DIR_NAME)
}

/// The file a workspace is kept in: its id with every character but a letter, a digit, `-` and
/// `_` written as `~` and its hex code, so any id is one safe file name and two ids never share one.
fn record_path(dir: &Path, id: &str) -> PathBuf {
    let name: String = Iterator::collect(Iterator::map(str::chars(id), |c| {
        if char::is_ascii_alphanumeric(&c) || c == '-' || c == '_' {
            format!("{c}")
        } else {
            format!("~{:x}", u32::from(c))
        }
    }));
    Path::join(&store_in(dir), format!("{name}.json"))
}

fn not_found(e: &JsonIoError) -> bool {
    matches!(e, JsonIoError::Io(io) if std::io::Error::kind(io) == std::io::ErrorKind::NotFound)
}

/// Splits the old single file into the folder: each workspace it holds that the folder doesn't
/// gets its own file, and the old file is set aside ([`set_aside`]). With no old file (a new
/// install, or split before) nothing happens; a split cut short is finished on the next call, as
/// the old file stays until every workspace is written. A record already in the folder is never
/// written over: an old file that comes back (a restore, a downgrade) holds older copies. An old
/// file that can't be read is set aside and said in the log, so it never stops the store.
fn split_old_file(dir: &Path) -> Result<(), String> {
    let old = file_in(dir);
    let file = match read_json::<File>(&old) {
        Ok(file) => file,
        Err(e) if not_found(&e) => return Ok(()),
        Err(e) => {
            log::warn!("{FILE_NAME}: can't be read, set aside: {e}");
            return set_aside(dir, &old);
        }
    };
    for record in &file.workspaces {
        if !Path::exists(&record_path(dir, &record.id)) {
            write_record(dir, record)?;
        }
    }
    set_aside(dir, &old)
}

/// Moves the old file to [`BACKUP_NAME`], or `BACKUP_NAME.1`, `.2`… when that is taken, so an
/// earlier backup is kept.
fn set_aside(dir: &Path, old: &Path) -> Result<(), String> {
    let mut to = Path::join(dir, BACKUP_NAME);
    let mut n = 0;
    while Path::exists(&to) {
        n += 1;
        to = Path::join(dir, format!("{BACKUP_NAME}.{n}"));
    }
    std::fs::rename(old, &to).map_err(|e| format!("{FILE_NAME}: {e}"))
}

fn write_record(dir: &Path, record: &SavedWorkspace) -> Result<(), String> {
    write_json_atomic(&record_path(dir, &record.id), record)
        .map_err(|e| format!("{DIR_NAME}/{}: {e}", record.id))
}

/// Runs `f` under the write lock, after the old file is split.
fn locked<T>(dir: &Path, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = Mutex::lock(&FILE_LOCK).unwrap_or_else(PoisonError::into_inner);
    split_old_file(dir)?;
    f()
}

/// The saved workspaces in `dir`, oldest first (then by id); none when there are none. A file
/// that can't be read is skipped and said in the log, so one bad file never hides the rest.
pub fn list_in(dir: &Path) -> Result<Vec<SavedWorkspace>, String> {
    locked(dir, || Ok(()))?;
    let entries = match std::fs::read_dir(store_in(dir)) {
        Ok(entries) => entries,
        Err(e) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(format!("{DIR_NAME}: {e}")),
    };
    let mut workspaces: Vec<SavedWorkspace> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if Path::extension(&path) != Some(std::ffi::OsStr::new("json")) {
            continue;
        }
        match read_json::<SavedWorkspace>(&path) {
            Ok(record) => Vec::push(&mut workspaces, record),
            Err(e) => log::warn!("{DIR_NAME}: skipping {path:?}: {e}"),
        }
    }
    <[SavedWorkspace]>::sort_by(&mut workspaces, |a, b| {
        Ord::cmp(&a.created_at_ms, &b.created_at_ms).then_with(|| Ord::cmp(&a.id, &b.id))
    });
    Ok(workspaces)
}

/// Puts `record` in its own file in `dir`, replacing the one with its id.
pub fn put_in(dir: &Path, record: SavedWorkspace) -> Result<(), String> {
    if !str::starts_with(&record.id, "ws:") {
        return Err(format!("not a named workspace id: {}", record.id));
    }
    locked(dir, || write_record(dir, &record))
}

/// Deletes the workspace with `id` from `dir`; a missing one is no change. The Foreman
/// workspace is refused: it can't be deleted.
pub fn delete_in(dir: &Path, id: &str) -> Result<(), String> {
    if id == foreman_workspace_id() {
        return Err(String::from("The Foreman workspace can't be deleted"));
    }
    locked(dir, || match std::fs::remove_file(record_path(dir, id)) {
        Err(e) if std::io::Error::kind(&e) != std::io::ErrorKind::NotFound => {
            Err(format!("{DIR_NAME}/{id}: {e}"))
        }
        _ => Ok(()),
    })
}

fn data_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    Manager::path(app)
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))
}

#[tauri::command]
pub async fn named_workspaces_list<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<SavedWorkspace>, String> {
    let dir = data_dir(&app)?;
    await_blocking("named_workspaces_list", move || list_in(&dir)).await
}

#[tauri::command]
pub async fn named_workspaces_put<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    record: SavedWorkspace,
) -> Result<(), String> {
    let dir = data_dir(&app)?;
    await_blocking("named_workspaces_put", move || put_in(&dir, record)).await
}

#[tauri::command]
pub async fn named_workspaces_delete<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
) -> Result<(), String> {
    let dir = data_dir(&app)?;
    await_blocking("named_workspaces_delete", move || delete_in(&dir, &id)).await
}

#[cfg(test)]
mod tests;
