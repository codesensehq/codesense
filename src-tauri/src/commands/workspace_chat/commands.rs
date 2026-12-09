// SPDX-License-Identifier: MIT
//! Tauri `#[command]` surface for workspace group chat in the agent inbox.
//!
//! Four commands:
//!   * `workspace_chat_send` — human compose (stamps `from = HUMAN`).
//!   * `workspace_chat_read` — paginated history + head id + archive flag.
//!   * `workspace_chat_list_workspaces` — picker/sidebar roll-up.
//!   * `workspace_chat_archive` — explicit archive toggle (chat-local stamp;
//!     the admission check reads SW-WC-1's registry).
//!
//! All four register in `lib.rs::invoke_handler![...]` (shared-plumbing
//! touch; full-workspace cargo required per `mq-cargo-queue-rules`).

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::index::ChatIndexEntry;
use super::media::{ChatSender, MediaRefusal};
use super::model::{MessageContentType, MessageKind, MessageOnClick, WorkspaceChatMessage, HUMAN};
use super::send::{ChatPost, SendRefusal};
use super::store::{ChatAppend, ChatStoreError, WorkspaceChatStore};

use crate::commands::agent_inbox::InboxTeam;
use crate::media::MediaInput;

use crate::commands::workspace_registry::WorkspaceRegistryState;

/// The event the FE listens for to re-fetch chat on an append.
pub const UPDATED_EVENT: &str = "codesense:workspace-chat-updated";

/// Payload for `codesense:workspace-chat-updated`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatUpdatedPayload {
    pub workspace_id: String,
    pub head_id: i64,
}

/// Result returned to the FE on a successful `send`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSendResult {
    pub message_id: i64,
    pub created_at_ms: i64,
    pub head_id: i64,
    /// The `client_id` the send named, echoed; absent when it named none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
}

/// Result returned to the FE on `read`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatReadResult {
    pub workspace_id: String,
    pub messages: Vec<super::model::WorkspaceChatMessage>,
    pub head_id: i64,
    pub archived: bool,
    pub human_read_id: i64,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn is_archived(app: &AppHandle, workspace_id: &str) -> bool {
    app.state::<WorkspaceRegistryState>()
        .get(workspace_id)
        .archived_at_ms
        .is_some()
}

/// Resolve the human sender's identity for a Tauri invoke-path send.
///
/// Precedence (per design §6):
/// 1. Active local profile's `display_name` when the user is signed in.
/// 2. The principal id as resolved from the ambient auth state.
/// 3. `USER` / `USERNAME` env var.
/// 4. The literal `"you"`.
async fn resolve_human_from(app: &AppHandle) -> String {
    let principal_display: Option<String> = super::super::route_to_context::resolve_ambient(app)
        .await
        .ok()
        .map(|(_, user_id)| crate::domain::Principal::from(user_id).as_str().to_string());

    // Prefer the active profile's display name.
    let display: String = super::super::local_profile::peek_active(app)
        .map(|p| p.display_name)
        .filter(|s| !s.trim().is_empty())
        .or(principal_display)
        .or_else(|| std::env::var("USER").ok())
        .or_else(|| std::env::var("USERNAME").ok())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "you".to_string());
    display
}

/// A committed post updates every view and offers native notices to the members it wakes
/// (see [`notify_workspace_members`]). Lifecycle rows update the transcript without
/// notifying agents.
pub fn fire_fanout(
    app: &AppHandle,
    workspace_id: &str,
    head_id: i64,
    kind: MessageKind,
    from: &str,
    text: &str,
) {
    let payload = ChatUpdatedPayload {
        workspace_id: workspace_id.to_string(),
        head_id,
    };
    if let Err(e) = app.emit(UPDATED_EVENT, &payload) {
        log::warn!(
            target: "workspace_chat",
            "emit {} for {}: {e}",
            UPDATED_EVENT,
            workspace_id,
        );
    }
    let launch = app.state::<super::super::dashboard_launch::DashboardLaunchState>();
    let roles = app.state::<WorkspaceChatStore>().held_role_names();
    notify_workspace_members_with_roles(&launch, workspace_id, kind, from, text, &roles, |handle| {
        super::super::host_inbox::mail_stored(app, handle)
    });
}

/// Tell the members a post wakes: every other member for the person's post, and only the
/// members an agent's post @mentions (see [`super::mention`]). The poster and lifecycle
/// rows tell no one. An untold member is not skipped for good: its next notice (mail, an
/// arm or a reconnect) announces the post, since what a notice announces is unchanged.
#[cfg(test)]
pub(crate) fn notify_workspace_members(
    launch: &super::super::dashboard_launch::DashboardLaunchState,
    workspace: &str,
    kind: MessageKind,
    from: &str,
    text: &str,
    tell: impl FnMut(&str),
) {
    notify_workspace_members_with_roles(launch, workspace, kind, from, text, &[], tell)
}

/// [`notify_workspace_members`], where a name some of `roles` (`(id, name)`) answers to
/// names the role, not a session of that name: a role is woken through its own delivery
/// (see [`super::role_chat::enqueue_role_mentions`]), not as a member.
pub(crate) fn notify_workspace_members_with_roles(
    launch: &super::super::dashboard_launch::DashboardLaunchState,
    workspace: &str,
    kind: MessageKind,
    from: &str,
    text: &str,
    roles: &[(String, String)],
    mut tell: impl FnMut(&str),
) {
    if kind == MessageKind::System {
        return;
    }
    let members = launch.chat_members(workspace);
    let named = (from != HUMAN).then(|| super::mention::resolve(text, roles, &members).sessions);
    for (handle, _) in &members {
        let woken = named.as_ref().is_none_or(|named| named.contains(&handle[..]));
        if handle != from && woken {
            tell(handle);
        }
    }
}

/// Append synchronously (fs + fsync + index rewrite) and return the committed
/// row. Callers in `async` handlers wrap this in `spawn_blocking` (CR-3).
fn append_blocking(
    store: &WorkspaceChatStore,
    at: ChatAppend,
) -> Result<super::model::WorkspaceChatMessage, ChatStoreError> {
    store.append(at, now_ms())
}

/// Append + emit the FE nudge event on the reactor thread (CR-3: callers
/// are responsible for having run the fs ops under `spawn_blocking`).
async fn append_and_emit(
    app: &AppHandle,
    at: ChatAppend,
) -> Result<super::model::WorkspaceChatMessage, ChatStoreError> {
    let workspace_id = at.workspace_id.clone();
    let app_clone = app.clone();
    let message = tauri::async_runtime::spawn_blocking(move || {
        let store = app_clone.state::<WorkspaceChatStore>();
        append_blocking(&store, at)
    })
    .await
    .map_err(|e| ChatStoreError::Io(std::io::Error::other(format!("join: {e}"))))??;
    fire_fanout(
        app,
        &workspace_id,
        message.message_id,
        message.kind,
        &message.from,
        &message.text,
    );
    Ok(message)
}

/// On first use of a workspace's chat, emit a `Chat started.` system row so
/// the thread opens with a dateable "day one" marker. Idempotent — subsequent
/// calls see an existing head and no-op. Best-effort; a failure logs and
/// doesn't block the caller's own append (the subsequent user/agent row is
/// still durable). Offloads the fs ops via `spawn_blocking` (CR-3).
///
/// The atomicity of "check + append message_id=1" lives in the store's
/// `append_if_first` method: the exists-check happens under the same mutex
/// as the write, so two concurrent `ensure_chat_started` calls cannot both
/// commit a duplicate anchor row (CR2-5).
pub async fn ensure_chat_started(app: &AppHandle, workspace_id: &str) {
    {
        let store = app.state::<WorkspaceChatStore>();
        if !store.is_installed() {
            return;
        }
        // Cheap short-circuit for the common path (chat already exists). The
        // authoritative check still happens inside `append_if_first` below.
        if store.exists(workspace_id) {
            return;
        }
    }
    let at = ChatAppend {
        role: None,
        client_id: None,
        workspace_id: workspace_id.to_string(),
        from: MessageKind::SYSTEM_FROM.to_string(),
        from_name: MessageKind::SYSTEM_FROM_NAME.to_string(),
        text: "Chat started.".to_string(),
        kind: MessageKind::System,
        content_type: Some(MessageContentType::Plain),
        on_click: None,
        primary_file: None,
        media: None,
    };
    let app_clone = app.clone();
    let now = now_ms();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let store = app_clone.state::<WorkspaceChatStore>();
        store.append_if_first(at, now)
    })
    .await;
    match outcome {
        Ok(Ok(Some(message))) => {
            fire_fanout(
                app,
                workspace_id,
                message.message_id,
                message.kind,
                &message.from,
                &message.text,
            );
        }
        Ok(Ok(None)) => {
            // Another writer committed the anchor row; nothing to do.
        }
        Ok(Err(e)) => log::warn!(
            target: "workspace_chat",
            "could not emit chat_started for {workspace_id}: {e}"
        ),
        Err(e) => log::warn!(
            target: "workspace_chat",
            "join emit chat_started for {workspace_id}: {e}"
        ),
    }
}

/// Append a system row — used from here (archive) and from external seams
/// (session_joined). Keeps system-emit discipline (always `MessageKind::System`,
/// never with on_click/primary_file). Callers that want fire-and-forget
/// semantics wrap this in their own `tauri::async_runtime::spawn` and chain
/// it with any sibling writes they want strictly ordered (CR2-2).
pub async fn emit_system_message(
    app: &AppHandle,
    workspace_id: &str,
    text: impl Into<String>,
) -> Result<super::model::WorkspaceChatMessage, ChatStoreError> {
    let at = ChatAppend {
        role: None,
        client_id: None,
        workspace_id: workspace_id.to_string(),
        from: MessageKind::SYSTEM_FROM.to_string(),
        from_name: MessageKind::SYSTEM_FROM_NAME.to_string(),
        text: text.into(),
        kind: MessageKind::System,
        content_type: Some(MessageContentType::Plain),
        on_click: None,
        primary_file: None,
        media: None,
    };
    append_and_emit(app, at).await
}

/// What the person reads when their send is refused: a short sentence that says how to
/// recover, for each refusal of their media; the engine's text otherwise. `media` is what
/// the send carried, for the wording.
pub(crate) fn human_send_error_for(refusal: &SendRefusal, media: Option<SentMedia>) -> String {
    let noun = match media {
        Some(SentMedia::Image) => "image",
        _ => "GIF",
    };
    match refusal {
        SendRefusal::Media(MediaRefusal::NoAlt) => {
            format!("Add a description for the {noun}, then send again.")
        }
        SendRefusal::Media(MediaRefusal::NoTeam) => {
            format!("This chat has no team, so it can't send a {noun}. Send text instead.")
        }
        SendRefusal::Media(MediaRefusal::Invalid(_)) if media == Some(SentMedia::Image) => {
            "This image can't be sent. Add it again, or send text.".into()
        }
        SendRefusal::Media(MediaRefusal::Invalid(_)) => {
            "This GIF can't be sent. Pick another one, or send text.".into()
        }
        SendRefusal::Store(ChatStoreError::LineTooLong) if media.is_some() => {
            format!("This message is too long to send with a {noun}. Shorten it and send again.")
        }
        SendRefusal::Store(e) => e.to_string(),
        SendRefusal::Join(e) => format!("join: {e}"),
    }
}

/// What a person's send carries besides text, for its refusal's wording.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SentMedia {
    Gif,
    Image,
}

/// Human compose, from the app window's chat (Tauri IPC is main-window only). `media`
/// is one GIF by `url`, sent with `team`, the chat's team: the team is read only when
/// the send carries media, and must be one this Mac syncs. A refused send writes
/// nothing: no `Chat started.` row, no message, no fan-out.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn workspace_chat_send(
    app: AppHandle,
    workspace_id: String,
    text: String,
    content_type: Option<MessageContentType>,
    on_click: Option<MessageOnClick>,
    primary_file: Option<String>,
    media: Option<MediaInput>,
    team: Option<InboxTeam>,
    client_id: Option<String>,
    image_token: Option<String>,
    image_tokens: Option<Vec<String>>,
) -> Result<ChatSendResult, String> {
    let wanted = crate::commands::agent_read_model::wanted_image_tokens(image_token, image_tokens);
    let trimmed: &str = text.trim();
    if trimmed == "" && media.is_none() && wanted.is_empty() {
        return Err(ChatStoreError::EmptyText.to_string());
    }
    if is_archived(&app, &workspace_id) {
        return Err("workspace archived".to_string());
    }
    let store = app.state::<WorkspaceChatStore>().inner().clone();
    if !store.is_installed() {
        return Err("workspace chat engine not installed".to_string());
    }
    let from_name = resolve_human_from(&app).await;
    let sent = match (&media, wanted.is_empty()) {
        (_, false) => Some(SentMedia::Image),
        (Some(_), true) => Some(SentMedia::Gif),
        (None, true) => None,
    };
    let with_media = sent.is_some();
    // Resolved once, here; a send that does not go puts every image back for its retry.
    let tokens = app.state::<crate::media::ingest::IngestTokens>();
    let staged = tokens.take_all(&wanted, std::time::Instant::now())?;
    let local_images: Vec<crate::media::Attachment> =
        staged.iter().map(|(_, image)| image.clone()).collect();
    let sender = ChatSender::Human {
        team: team.filter(|_| with_media).map(Into::into),
    };
    let client_id: Option<String> =
        crate::weft::inbox::clean_client_id(client_id.as_deref()).map(str::to_string);
    let post = ChatPost {
        role: None,
        client_id,
        workspace: workspace_id.clone(),
        from_name,
        text,
        content_type,
        on_click,
        primary_file,
        media,
        local_images,
    };
    let host = crate::commands::agent_inbox::AppInboxHost::port(app.clone());
    // First-use: `Chat started.` is message id=1, written only once the send is checked.
    let started = ensure_chat_started(&app, &workspace_id);
    let fanout = |m: &WorkspaceChatMessage| {
        fire_fanout(&app, &m.workspace_id, m.message_id, m.kind, &m.from, &m.text)
    };
    let msg = super::send::send(&host, &store, sender, post, started, fanout).await;
    tokens.settle_all(staged, msg.is_ok(), std::time::Instant::now());
    let msg = msg.map_err(|e| human_send_error_for(&e, sent))?;
    // `@role` in the person's post reaches the role's holder, or waits for the next one.
    super::role_chat::enqueue_role_mentions(&app, &msg, None).await;
    Ok(ChatSendResult {
        message_id: msg.message_id,
        created_at_ms: msg.created_at_ms,
        head_id: msg.message_id,
        client_id: msg.client_id,
    })
}

/// The chat composer stages the image the OS dropped at `path` on the main window: the
/// host reads it only when that window's drag-drop delivered it in the last minute,
/// keeps it in the media cache and returns a single-use token for the send.
#[tauri::command]
pub async fn workspace_chat_ingest_drop(
    app: AppHandle,
    window: tauri::WebviewWindow,
    path: String,
) -> Result<crate::media::ingest::IngestedImage, String> {
    let label = main_label(&window)?;
    crate::commands::await_blocking("media.ingest_drop", move || {
        let media = crate::media::app_state(&app).ok_or("media unavailable")?;
        crate::media::ingest::ingest_drop(
            &media,
            &app.state::<crate::media::ingest::DropRegistry>(),
            &app.state::<crate::media::ingest::IngestTokens>(),
            &label,
            std::path::Path::new(&path),
            std::time::Instant::now(),
        )
    })
    .await
}

/// The chat composer stages a pasted image, its bytes the raw IPC body, as
/// [`workspace_chat_ingest_drop`] does a dropped one.
#[tauri::command]
pub async fn workspace_chat_ingest_paste(
    app: AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<crate::media::ingest::IngestedImage, String> {
    main_label(&window)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the image bytes".into());
    };
    if bytes.len() > crate::media::MAX_BYTES {
        return Err("That image is over 8 MB.".into());
    }
    let bytes = bytes.clone();
    crate::commands::await_blocking("media.ingest_paste", move || {
        let media = crate::media::app_state(&app).ok_or("media unavailable")?;
        crate::media::ingest::ingest_paste(
            &media,
            &app.state::<crate::media::ingest::IngestTokens>(),
            bytes,
            std::time::Instant::now(),
        )
    })
    .await
}

/// `window`'s label, refused unless it is the main window.
fn main_label(window: &tauri::WebviewWindow) -> Result<String, String> {
    let label = window.label();
    if !crate::windows::is_main(label) {
        return Err("images can be added only in the main window".into());
    }
    Ok(label.to_string())
}

/// Load the image of message `message_id` in `workspace`'s chat, held for a tap or
/// failed. Refused when its team's media is off.
#[tauri::command]
pub async fn load_workspace_chat_media(
    app: AppHandle,
    workspace: String,
    message_id: i64,
) -> Result<(), String> {
    let host = crate::commands::agent_inbox::AppInboxHost::port(app);
    super::media::load(&host, &workspace, message_id).await
}

/// The bytes of image `sha256` on message `message_id` in `workspace`'s chat, framed as
/// `read_inbox_media` frames them. The message must carry it as a cached attachment.
#[tauri::command]
pub async fn read_workspace_chat_media(
    app: AppHandle,
    workspace: String,
    message_id: i64,
    sha256: String,
) -> Result<tauri::ipc::Response, String> {
    let host = crate::commands::agent_inbox::AppInboxHost::port(app);
    let media = super::media::read(&host, &workspace, message_id, &sha256).await?;
    Ok(tauri::ipc::Response::new(media.into_frame()))
}

/// Observational history read. Only the explicit human-view command moves the human
/// position; agent acknowledgements come from their own MCP reads.
#[tauri::command]
pub async fn workspace_chat_read(
    app: AppHandle,
    workspace_id: String,
    since: Option<i64>,
    limit: Option<u32>,
) -> Result<ChatReadResult, String> {
    {
        let store = app.state::<WorkspaceChatStore>();
        if !store.is_installed() {
            return Err("workspace chat engine not installed".to_string());
        }
    }
    let archived = is_archived(&app, &workspace_id);
    let app_clone = app.clone();
    let ws = workspace_id.clone();
    let out = tauri::async_runtime::spawn_blocking(move || {
        let store = app_clone.state::<WorkspaceChatStore>();
        Ok::<_, ChatStoreError>((store.read(&ws, since, limit)?, store.human_read_id(&ws)?))
    })
    .await
    .map_err(|e| format!("join: {e}"))?
    .map_err(|e| e.to_string())?;
    let (mut out, human_read_id) = out;
    let host = crate::commands::agent_inbox::AppInboxHost::port(app);
    super::media::present(&*host, &out.workspace_id, &mut out.messages).await;
    Ok(ChatReadResult {
        human_read_id,
        workspace_id: out.workspace_id,
        messages: out.messages,
        head_id: out.head_id,
        archived,
    })
}

/// The person reacts to a message in a workspace's chat: `remove` omitted toggles, `Some(false)`
/// adds, `Some(true)` removes. The emoji is held to the inbox's rule (`weft::reactions`), and the
/// reaction is kept in the chat's reactions sidecar. Every view re-reads on the updated event; a
/// reaction is not a post, so nobody is woken or notified.
#[tauri::command]
pub async fn workspace_chat_react(
    app: AppHandle,
    workspace_id: String,
    message_id: i64,
    emoji: String,
    remove: Option<bool>,
) -> Result<crate::weft::reactions::ReactOutcome, String> {
    if is_archived(&app, &workspace_id) {
        return Err(ChatStoreError::Archived.to_string());
    }
    let task_app = app.clone();
    let ws = workspace_id.clone();
    let (outcome, head_id) = tauri::async_runtime::spawn_blocking(move || {
        let store = task_app.state::<WorkspaceChatStore>();
        let outcome = store.react(&ws, message_id, HUMAN, &emoji, remove)?;
        Ok::<_, ChatStoreError>((outcome, store.head_id(&ws)))
    })
    .await
    .map_err(|e| format!("join: {e}"))?
    .map_err(|e| e.to_string())?;
    if let Err(e) = app.emit(
        UPDATED_EVENT,
        &ChatUpdatedPayload {
            workspace_id,
            head_id,
        },
    ) {
        log::warn!(target: "workspace_chat", "emit {UPDATED_EVENT}: {e}");
    }
    Ok(outcome)
}

#[tauri::command]
pub async fn workspace_chat_mark_viewed(
    app: AppHandle,
    workspace_id: String,
    through_id: i64,
) -> Result<(), String> {
    let app_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app_task
            .state::<WorkspaceChatStore>()
            .note_human_read(&workspace_id, through_id)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("codesense:workspace-chat-viewed", ());
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HumanChatRoom {
    pub workspace_id: String,
    pub unread: u32,
    pub agents: usize,
}

#[tauri::command]
pub async fn workspace_chat_human_rooms(app: AppHandle) -> Result<Vec<HumanChatRoom>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<WorkspaceChatStore>();
        let launch = app.state::<super::super::dashboard_launch::DashboardLaunchState>();
        let mut ids: std::collections::BTreeSet<_> = WorkspaceChatStore::list(&store)
            .into_iter()
            .map(|w| w.workspace_id)
            .collect();
        ids.extend(launch.chat_workspaces());
        ids.into_iter()
            .map(|workspace_id| {
                let unread = store
                    .human_unread(&workspace_id)
                    .map_err(|e| e.to_string())?
                    .count;
                let agents = launch.chat_recipients(&workspace_id, None).len();
                Ok(HumanChatRoom {
                    workspace_id,
                    unread,
                    agents,
                })
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())?
}

/// List every workspace with a chat log for the sidebar.
#[tauri::command]
pub async fn workspace_chat_list_workspaces(app: AppHandle) -> Result<Vec<ChatIndexEntry>, String> {
    let store = app.state::<WorkspaceChatStore>();
    if !store.is_installed() {
        return Ok(Vec::new());
    }
    // `list()` is a short in-memory copy of the cached index; safe on the
    // reactor thread.
    let registry = app.state::<WorkspaceRegistryState>();
    let mut rows = store.list();
    // Overlay the SW-WC-1 archive flag (source of truth) onto each row so a
    // picker that filters on `archivedAtMs` sees the current state. Overlay
    // unconditionally: if the registry says the workspace is active, a
    // stale chat-local archive stamp from a prior `workspace_chat_archive`
    // call MUST be cleared — otherwise an unarchive via SW-WC-1 leaves the
    // sidebar reporting the workspace as archived forever (CR2-4).
    for row in rows.iter_mut() {
        row.archived_at_ms = registry.get(&row.workspace_id).archived_at_ms;
    }
    rows.sort_by(|a, b| b.last_message_at_ms.cmp(&a.last_message_at_ms));
    Ok(rows)
}

/// Archive a workspace through the chat engine's surface. CR3-9: delegates
/// to SW-WC-1's `archive_workspace` so a FE caller sees a single consistent
/// archive semantic — registry flag flipped, chat-local stamp written,
/// `Workspace archived.` lifecycle row persisted, archive-changed event
/// emitted. Previously this command stamped only the chat-local flag and
/// left `is_archived` false, so a FE that invoked it believed the workspace
/// was archived while writes to it still succeeded.
#[tauri::command]
pub async fn workspace_chat_archive(app: AppHandle, workspace_id: String) -> Result<(), String> {
    super::super::workspace_registry::archive_workspace(app, workspace_id)
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::workspace_chat::store::WorkspaceChatStore;
    use tempfile::TempDir;

    #[test]
    fn system_message_matches_system_sentinel_shape() {
        let tmp = TempDir::new().unwrap();
        let store = WorkspaceChatStore::default();
        store.install(tmp.path());
        let at = ChatAppend {
            role: None,
            client_id: None,
            workspace_id: "story:a".to_string(),
            from: MessageKind::SYSTEM_FROM.to_string(),
            from_name: MessageKind::SYSTEM_FROM_NAME.to_string(),
            text: "Chat started.".to_string(),
            kind: MessageKind::System,
            content_type: Some(MessageContentType::Plain),
            on_click: None,
            primary_file: None,
            media: None,
        };
        let m = store.append(at, 1).unwrap();
        assert_eq!(m.from, "system");
        assert_eq!(m.from_name, "System");
        assert!(matches!(m.kind, MessageKind::System));
    }

    use crate::commands::dashboard_launch::{DashboardLaunchState, LaunchMeta, LaunchRecord};
    use crate::commands::workspace_chat::HUMAN;

    /// A room of launched members, each `(handle, display name)`, plus one in another room.
    fn room(members: &[(&str, &str)]) -> DashboardLaunchState {
        let state = DashboardLaunchState::new(8);
        let launch = |handle: &str, story: &str| {
            state
                .begin_with_provenance(
                    handle,
                    None,
                    LaunchRecord {
                        meta: LaunchMeta {
                            story: Some(story.into()),
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                )
                .unwrap();
            state.bind(handle, &format!("s-{handle}"), None).unwrap();
        };
        for (handle, name) in members {
            launch(handle, "story-a");
            state.set_display_name(handle, name);
        }
        launch("elsewhere", "story-b");
        state
    }

    const ROOM: &[(&str, &str)] = &[
        ("lead", "lead"),
        ("reviewer", "Reviewer"),
        ("claude", "Claude"),
        ("claude-2", "Claude 2"),
        ("dev", "dev"),
        ("dev-2", "dev-2"),
    ];

    fn told(from: &str, text: &str, kind: MessageKind) -> Vec<String> {
        let state = room(ROOM);
        let mut told = Vec::new();
        notify_workspace_members(&state, "story:story-a", kind, from, text, |h| {
            told.push(h.to_string())
        });
        told.sort();
        told
    }

    fn chat(from: &str, text: &str) -> Vec<String> {
        told(from, text, MessageKind::Chat)
    }

    #[test]
    fn a_persons_post_tells_every_member() {
        assert_eq!(
            chat(HUMAN, "standup?"),
            ["claude", "claude-2", "dev", "dev-2", "lead", "reviewer"]
        );
    }

    #[test]
    fn an_agents_plain_post_tells_no_one() {
        assert!(chat("lead", "standup is done").is_empty());
    }

    #[test]
    fn an_agents_post_tells_only_the_members_it_mentions() {
        assert_eq!(chat("lead", "@reviewer please look"), ["reviewer"]);
        assert_eq!(chat("lead", "@REVIEWER please look"), ["reviewer"]);
        assert_eq!(chat("lead", "@Claude 2 take this"), ["claude-2"]);
        assert_eq!(chat("lead", "@Claude take this"), ["claude"]);
        assert_eq!(chat("lead", "@dev take this"), ["dev"]);
        assert_eq!(chat("lead", "@dev-2 take this"), ["dev-2"]);
        assert!(chat("lead", "@Claude 23 there?").is_empty());
        assert_eq!(chat("lead", "thanks @dev."), ["dev"]);
        assert_eq!(chat("lead", "@dev, thanks"), ["dev"]);
        assert!(chat("lead", "see `@dev`").is_empty());
        assert!(chat("lead", "```\n@dev\n```").is_empty());
    }

    #[test]
    fn a_mention_of_a_member_elsewhere_tells_no_one() {
        assert!(chat("lead", "@elsewhere hi").is_empty());
    }

    #[test]
    fn the_poster_is_never_told() {
        assert!(chat("dev", "@dev note to self").is_empty());
        assert_eq!(chat("dev", "@dev and @reviewer"), ["reviewer"]);
    }

    #[test]
    fn a_system_row_tells_no_one() {
        assert!(told("system", "@dev joined", MessageKind::System).is_empty());
        assert!(told(HUMAN, "anything", MessageKind::System).is_empty());
    }

    #[test]
    fn with_only_dev_a_member_a_longer_mention_tells_no_one() {
        let state = room(&[("dev", "dev"), ("lead", "lead")]);
        let mut told = Vec::new();
        notify_workspace_members(
            &state,
            "story:story-a",
            MessageKind::Chat,
            "lead",
            "@dev-2 take this",
            |h| told.push(h.to_string()),
        );
        assert!(told.is_empty());
    }
}
