// SPDX-License-Identifier: MIT
//! Saved named workspaces: `named-workspaces.json` in the app data folder, one entry per
//! workspace a person or an agent saved. Local app state, never the context repo, and a file of
//! its own so the group files' strict head parse is untouched. The window's named-workspaces
//! slice owns the records; these commands only list, put and delete them, each write atomic
//! (temp file plus rename) under one lock so two puts never lose each other's entry.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::commands::async_helpers::await_blocking;
use crate::shared::json_io::{read_json, write_json_atomic, JsonIoError};

const FILE_NAME: &str = "named-workspaces.json";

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

/// Serialises each read-modify-write of the file.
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

/// An agent tab a saved workspace relaunches on reopen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgent {
    pub agent_key: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tile_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launched_here: Option<bool>,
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

#[derive(Debug, Default, Serialize, Deserialize)]
struct File {
    version: u32,
    workspaces: Vec<SavedWorkspace>,
}

fn file_in(dir: &Path) -> PathBuf {
    Path::join(dir, FILE_NAME)
}

/// The saved workspaces in `dir`; none when the file is missing.
pub fn list_in(dir: &Path) -> Result<Vec<SavedWorkspace>, String> {
    match read_json::<File>(&file_in(dir)) {
        Ok(file) => Ok(file.workspaces),
        Err(JsonIoError::Io(e)) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("{FILE_NAME}: {e}")),
    }
}

/// Puts `record` in `dir`'s file, replacing the entry with its id.
pub fn put_in(dir: &Path, record: SavedWorkspace) -> Result<(), String> {
    if !str::starts_with(&record.id, "ws:") {
        return Err(format!("not a named workspace id: {}", record.id));
    }
    let _guard = Mutex::lock(&FILE_LOCK).unwrap_or_else(PoisonError::into_inner);
    let mut workspaces = list_in(dir)?;
    let slot = Iterator::position(&mut workspaces.iter(), |w| w.id == record.id);
    match slot {
        Some(at) => workspaces[at] = record,
        None => Vec::push(&mut workspaces, record),
    }
    write(dir, workspaces)
}

/// Deletes the entry with `id` from `dir`'s file; a missing one is no change. The Foreman
/// workspace is refused: it can't be deleted.
pub fn delete_in(dir: &Path, id: &str) -> Result<(), String> {
    if id == foreman_workspace_id() {
        return Err(String::from("The Foreman workspace can't be deleted"));
    }
    let _guard = Mutex::lock(&FILE_LOCK).unwrap_or_else(PoisonError::into_inner);
    let mut workspaces = list_in(dir)?;
    let before = Vec::len(&workspaces);
    Vec::retain(&mut workspaces, |w| w.id != id);
    if Vec::len(&workspaces) == before {
        return Ok(());
    }
    write(dir, workspaces)
}

fn write(dir: &Path, workspaces: Vec<SavedWorkspace>) -> Result<(), String> {
    let file = File {
        version: 1,
        workspaces,
    };
    write_json_atomic(&file_in(dir), &file).map_err(|e| format!("{FILE_NAME}: {e}"))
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
