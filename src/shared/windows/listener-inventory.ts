// SPDX-License-Identifier: MIT
/**
 * Every global Tauri listener in the app, one row per call site, with the
 * scope `listenScoped` registers it under (see `listen-scoped.ts` for what
 * each scope does). A row is keyed by `{file, event}`: `file` is relative to
 * `src/`, and `event` is the literal or constant named at the call, or
 * `{name}` / `{prefix-*}` for an event name built at run time.
 *
 * How a row is classed:
 * - `main-only`: the handler acts for the app rather than reading for its
 *   window: persistence, MCP actions, pane-open, render replies, prompts and
 *   one-off toasts, app lifecycle, and the path events Rust still
 *   broadcasts (`worktree-file-change`). `main`'s `context-file-change` rows
 *   stay here too: Rust routes every change to `main` and to the satellites
 *   holding the file, and `main`'s handlers refresh what the whole app shows.
 * - `every-window`: the handler re-reads or caches something its own window
 *   shows; doing it in each window is correct and idempotent.
 * - `owning-window`: the event is about one terminal session or stream, which a
 *   satellite shows only once a later story gives it workspaces and an `owns`,
 *   or about a file a satellite holds (`shared/windows/path-listeners.ts`).
 * - `this-window`: as `owning-window`, for an event Rust emits to one window's
 *   label (a terminal stream's output), so no other window hears it.
 *
 * `listener-inventory.test.ts` keeps this list and the code in step: a call
 * with no row, a scope that differs from its row, or a row whose site is gone
 * fails it. A new global listener goes through `listenScoped` with a row here.
 */
import type { ListenerScope } from "./listen-scoped";

export interface ListenerRow {
  /** The file of the call, relative to `src/`. */
  file: string;
  /** The event as named at the call: a literal, a constant, or `{…}` when built at run time. */
  event: string;
  scope: ListenerScope;
  /** Why the row has its scope. */
  why: string;
}

// prettier-ignore
export const LISTENER_INVENTORY: readonly ListenerRow[] = [
  { file: "shared/hooks/use-app-action-bridge.ts", event: "app:action-request", scope: "main-only", why: "runs an agent's app view action in the tile showing it; Rust sends it to main" },
  { file: "shared/hooks/use-app-action-bridge.ts", event: "app:drive-pause", scope: "main-only", why: "stops a paused agent's action in flight at its next yield point, in the tile main drives it in; Rust sends it to main" },
  { file: "shared/hooks/use-app-action-bridge.ts", event: "app:drive-resume", scope: "main-only", why: "lets a resumed agent's next action run in main's tiles; Rust sends it to main" },
  { file: "features/browser/lib/browser-shortcuts.ts", event: "BROWSER_SHORTCUT_EVENT", scope: "every-window", why: "each window's Browser tabs act on the History and address-field shortcuts their page passed up; only the tab whose key it names acts" },
  { file: "features/browser/lib/browser-pages.ts", event: "BROWSER_STATE_EVENT", scope: "every-window", why: "each window's Browser tabs name themselves and fill their address row from their page's state" },
  { file: "features/browser/lib/browser-pages.ts", event: "BROWSER_POPUP_EVENT", scope: "every-window", why: "a page's popup opens beside its opener tab, in whichever window holds that tab, and closing itself shows the opener again" },
  { file: "features/browser/lib/favicon.ts", event: "FAVICON_EVENT", scope: "every-window", why: "each window's Browser tabs, suggestions and History show a site's favicon once the engine keeps it" },
  { file: "features/presence/hooks/use-present-set-mirror.ts", event: "presence:present-changed", scope: "main-only", why: "the agent list's faces read the present set the engine enforces; the engine sends a full snapshot on each change" },
  { file: "features/presence/hooks/use-presence-stream.ts", event: "app:action-event", scope: "main-only", why: "feeds agent presence from the action events; Rust sends them to main" },
  { file: "shared/hooks/use-app-action-bridge.ts", event: "app:settings-changed", scope: "main-only", why: "an instance's settings change reaches its open frames through main, which holds their registry; Rust sends it to main" },
  { file: "shared/lib/tauri-listeners.ts", event: "renderer-memory-pressure", scope: "every-window", why: "the watchdog samples every window's web content, and each window's tile host halves its cap" },
  { file: "app/App.tsx", event: "dep-status-changed", scope: "every-window", why: "re-reads dependency status for this window's gate" },
  { file: "app/App.tsx", event: "worktree-file-change", scope: "main-only", why: "path event, broadcast by Rust until it is routed to one window" },
  { file: "app/App.tsx", event: "local-profiles-changed", scope: "every-window", why: "profile event: each window re-reads auth" },
  { file: "shared/windows/quit-flush.ts", event: "QUIT_FLUSH_EVENT", scope: "every-window", why: "Rust waits for every window's flush ack" },
  { file: "shared/windows/window-list.ts", event: "LIST_CHANGED_EVENT", scope: "every-window", why: "each window names the window a tile is live in by its number" },
  { file: "shared/windows/can-move-check.ts", event: "CAN_MOVE_CHECK_EVENT", scope: "every-window", why: "each owner answers the up-front move check for its own keys" },
  { file: "shared/windows/main-close.ts", event: "QUIT_REFUSED_EVENT", scope: "main-only", why: "Rust tells main why its close did not quit" },
  { file: "shared/windows/open-in-main.ts", event: "OPEN_IN_MAIN_EVENT", scope: "main-only", why: "Rust sends a satellite's open to the main window, which opens it" },
  { file: "shared/windows/return-check.ts", event: "RETURN_CHECK_EVENT", scope: "every-window", why: "Rust asks the satellite it closes; only a satellite mounts it" },
  { file: "shared/windows/return-check.ts", event: "RETURN_CHECK_CANCEL_EVENT", scope: "every-window", why: "ends the round Rust asked this satellite" },
  { file: "app/App.tsx", event: "CONTEXT_FILE_CHANGE_EVENT", scope: "main-only", why: "Rust routes every change to main, which refreshes for the app" },
  { file: "app/hooks/use-composite-overlay-refresh.ts", event: "SYNC_WAVE_COMPLETED_EVENT", scope: "every-window", why: "refreshes this window's overlay" },
  { file: "app/hooks/use-composite-overlay-refresh.ts", event: "CONTEXT_FILE_CHANGE_EVENT", scope: "main-only", why: "Rust routes every change to main, which refreshes for the app" },
  { file: "app/hooks/use-dashboard-stream.ts", event: "AGENT_DONE_EVENT", scope: "every-window", why: "feeds this window's dashboard streams" },
  { file: "app/hooks/use-dashboard-stream.ts", event: "AGENT_MESSAGE_EVENT", scope: "every-window", why: "feeds this window's dashboard streams" },
  { file: "app/hooks/use-dashboard-stream.ts", event: "AGENT_PROGRESS_EVENT", scope: "every-window", why: "feeds this window's dashboard streams" },
  { file: "app/hooks/use-epic-repos-reassembly.ts", event: "EPIC_REPOS_CHANGED_EVENT", scope: "main-only", why: "re-assembles worktrees: one window acts" },
  { file: "app/hooks/use-sync-wave-rescan.ts", event: "SYNC_WAVE_COMPLETED_EVENT", scope: "every-window", why: "refreshes this window's file views" },
  { file: "app/update-toast.tsx", event: "update-download-progress", scope: "main-only", why: "the app update runs from main" },
  { file: "features/agent-context/hooks/use-agent-context.ts", event: "AGENTS_CHANGED_EVENT", scope: "every-window", why: "re-reads an agent's context" },
  { file: "features/agent-context/hooks/use-agent-context.ts", event: "CONTEXT_FILE_CHANGE_EVENT", scope: "main-only", why: "Rust routes every change to main, which refreshes for the app" },
  { file: "features/agent-context/hooks/use-agent-context-union.ts", event: "AGENTS_CHANGED_EVENT", scope: "every-window", why: "marks an agent's context set stale for a re-read" },
  { file: "features/agent-context/hooks/use-agent-context-union.ts", event: "CONTEXT_FILE_CHANGE_EVENT", scope: "main-only", why: "Rust routes every change to main, which refreshes for the app" },
  { file: "features/agents/lib/agent-names.ts", event: "AGENTS_CHANGED_EVENT", scope: "every-window", why: "re-reads agent names" },
  { file: "features/agents/lib/agent-names.ts", event: "CONTEXT_INDEX_CHANGED_EVENT", scope: "every-window", why: "re-reads agent names" },
  { file: "features/viewer/lib/installed-app-tiles.ts", event: "CONTEXT_INDEX_CHANGED_EVENT", scope: "every-window", why: "an open + menu re-reads its installed app tiles when an app package changes" },
  { file: "features/viewer/lib/installed-app-tiles.ts", event: "CONTEXT_FILE_CHANGE_EVENT", scope: "every-window", why: "an open + menu re-reads its installed app tiles when a file under apps/ changes" },
  { file: "features/agents/lib/agent-names.ts", event: "SESSION_STATE_CHANGED_EVENT", scope: "every-window", why: "re-reads agent names" },
  { file: "features/agents/lib/agent-names.ts", event: "PTY_EXIT_EVENT", scope: "every-window", why: "re-reads agent names" },
  { file: "features/agents/lib/agent-prepare-progress.ts", event: "AGENT_PREPARE_PROGRESS_EVENT", scope: "every-window", why: "progress for the window that asked" },
  { file: "features/agents/lib/use-agent-preview.ts", event: "dep-status-changed", scope: "every-window", why: "re-reads dependency status" },
  { file: "features/attachment/components/source-repo-pill.tsx", event: "SYNC_REPO_LOOKS_GONE_EVENT", scope: "every-window", why: "this pill's state" },
  { file: "features/dashboard-publishing/use-dashboard-manager.ts", event: "CONTEXT_INDEX_CHANGED_EVENT", scope: "every-window", why: "re-reads dashboards when the index changes" },
  { file: "features/dashboard/components/nav-selection.ts", event: "CONTEXT_INDEX_CHANGED_EVENT", scope: "every-window", why: "re-reads the nav when the index changes" },
  { file: "features/dashboard/lib/dashboard-commands.ts", event: "COMMAND_RUN_EVENT", scope: "main-only", why: "runs a command: one window acts" },
  { file: "features/dashboard/lib/live-hub.ts", event: "{event}", scope: "every-window", why: "the live hub's injected listen; the host releases a window's subscriptions on Destroyed" },
  { file: "features/git-sync/lib/shown-read.ts", event: "CONTEXT_GIT_MOVED_EVENT", scope: "every-window", why: "re-reads a shown worktree list or lead diff when a branch head moves" },
  { file: "features/git-sync/lib/use-context-git-source.ts", event: "CONTEXT_GIT_MOVED_EVENT", scope: "every-window", why: "re-reads a repo's git state" },
  { file: "features/git-sync/lib/use-context-git-source.ts", event: "CONTEXT_REPO_STATUS_CHANGED_EVENT", scope: "every-window", why: "re-reads a repo's git state" },
  { file: "features/git-sync/lib/use-file-redline.ts", event: "CONTEXT_GIT_MOVED_EVENT", scope: "every-window", why: "re-reads a repo's baseline" },
  { file: "features/git-sync/lib/use-nav-source-counts.ts", event: "CONTEXT_GIT_MOVED_EVENT", scope: "every-window", why: "re-reads an open source menu's counts" },
  { file: "features/inbox/hooks/use-agent-pins.ts", event: "AGENT_PINS_CHANGED_EVENT", scope: "every-window", why: "re-reads pins" },
  { file: "features/inbox/hooks/inbox-reader.ts", event: "{event}", scope: "every-window", why: "re-reads the inbox (one shared read per inbox for every reader of it), which the title-bar count shows in every window" },
  { file: "features/inbox/hooks/use-session-record.ts", event: "{event}", scope: "every-window", why: "re-reads a session record (live-hub's SESSION_RECORD_EVENTS)" },
  { file: "features/license/api.ts", event: "LICENSE_STATE_EVENT", scope: "every-window", why: "license state shown in every window" },
  { file: "features/machines/components/machines-group.tsx", event: "terminal-restore-changed", scope: "every-window", why: "re-reads a machine's recorded tabs" },
  { file: "features/machines/lib/remote-story-workspace.ts", event: "REMOTE_WORKSPACE_PROGRESS_EVENT", scope: "every-window", why: "progress for the window that asked" },
  { file: "features/machines/lib/update-all.ts", event: "UPDATE_RUN_EVENT", scope: "every-window", why: "shows update runs" },
  { file: "features/machines/stores/machines-store.ts", event: "MACHINES_CHANGED_EVENT", scope: "every-window", why: "re-reads machines" },
  { file: "features/notes/lib/use-note-history.ts", event: "NOTES_CHANGED_EVENT", scope: "every-window", why: "re-reads note history" },
  { file: "features/org/components/context-attachments.tsx", event: "context-attachments-changed", scope: "every-window", why: "re-reads attachments" },
  { file: "features/org/components/missing-context-repos.tsx", event: "context-attachments-changed", scope: "every-window", why: "re-reads attachments" },
  { file: "features/org/hooks/use-org-discovery.ts", event: "context-attachments-changed", scope: "every-window", why: "re-reads attachments" },
  { file: "features/org/hooks/use-org-registry-sync.ts", event: "SOURCE_ATTACHMENTS_CHANGED_EVENT", scope: "every-window", why: "keeps this window's org store current" },
  { file: "features/org/hooks/use-org-registry-sync.ts", event: "ORG_REGISTRY_CHANGED_EVENT", scope: "every-window", why: "keeps this window's org store current; main makes the registry calls" },
  { file: "features/org/hooks/use-org-registry-sync.ts", event: "ACTIVE_TEAM_SWITCH_EVENT", scope: "main-only", why: "an agent's team switch (mcp:set-active-team) applies to main" },
  { file: "features/routines/stores/routines-store.ts", event: "ROUTINES_CHANGED_EVENT", scope: "every-window", why: "re-reads routines" },
  { file: "features/routines/stores/routines-store.ts", event: "AGENTS_CHANGED_EVENT", scope: "every-window", why: "re-reads routines" },
  { file: "features/settings/components/general-section.tsx", event: "dep-status-changed", scope: "every-window", why: "settings read" },
  { file: "features/shell/components/terminal-activity-upgrade.tsx", event: "terminal-activity-upgrade-required", scope: "main-only", why: "one upgrade prompt, in main" },
  { file: "features/shell/components/terminal-server-prompt.tsx", event: "TERMINAL_SERVER_INCOMPATIBLE_EVENT", scope: "main-only", why: "one install prompt, in main" },
  { file: "features/shell/components/terminal-server-prompt.tsx", event: "TERMINAL_SERVER_REFUSED_EVENT", scope: "main-only", why: "one install prompt, in main" },
  { file: "features/shell/components/terminal-server-prompt.tsx", event: "TERMINAL_SERVER_RESTARTED_EVENT", scope: "main-only", why: "one restart toast, in main" },
  { file: "features/shell/hooks/use-finder-opens.ts", event: "FINDER_OPENS_EVENT", scope: "main-only", why: "Rust queues the files Finder opens with CodeSense and nudges main, which opens them as tiles" },
  { file: "features/groups/use-agent-open-events.ts", event: "TILES_AGENT_OPENED_EVENT", scope: "this-window", why: "Rust emits an agent's tile open to the landing window only, which marks the tab and posts the status line" },
  { file: "features/groups/use-agent-open-events.ts", event: "TILES_PIN_FIRST_EVENT", scope: "this-window", why: "Rust emits an agent's unpinned cross-repo open to the landing window only, which asks to pin it" },
  { file: "features/shell/hooks/use-epic-assembly-listener.ts", event: "WORKTREE_RUN_COMPLETED_EVENT", scope: "every-window", why: "this window's sync chip" },
  { file: "features/shell/lib/inbox-waiting.ts", event: "AGENT_INBOX_CHANGED_EVENT", scope: "every-window", why: "re-reads the Inbox count this window draws (the pinned edge and the title bar draw it in main only)" },
  { file: "features/shell/right-pane/panes/use-register-pane-panels.ts", event: "PANE_OPEN_EVENT", scope: "main-only", why: "pane-open opens in main (AC 3)" },
  { file: "features/story-launch/use-story-agent-launch.tsx", event: "dep-status-changed", scope: "every-window", why: "re-reads dependency status" },
  { file: "features/viewer/components/agent-result-panel.tsx", event: "{mcp:agent-output-*}", scope: "every-window", why: "one run's output, for the panel showing it" },
  { file: "features/viewer/hooks/use-background-mode-notification.ts", event: "BACKGROUND_MODE_ENTERED_EVENT", scope: "main-only", why: "one explainer, which writes a setting" },
  { file: "features/viewer/hooks/use-role-holdings.ts", event: "AGENT_STATE_CHANGED_EVENT", scope: "every-window", why: "re-reads role holdings" },
  { file: "features/viewer/hooks/use-session-cwd-revision.ts", event: "pty-osc7", scope: "owning-window", why: "a terminal session's cwd" },
  { file: "features/viewer/hooks/use-session-prompt.ts", event: "pty-osc133", scope: "owning-window", why: "a terminal session's prompt marks" },
  { file: "features/viewer/hooks/use-session-prompt.ts", event: "SESSION_GIT_MOVED_EVENT", scope: "every-window", why: "names its sessions; each window reads the captions it shows" },
  { file: "features/viewer/hooks/use-team-landing-page.ts", event: "CONTEXT_FILE_CHANGE_EVENT", scope: "main-only", why: "Rust routes every change to main, which refreshes for the app" },
  { file: "features/viewer/hooks/use-team-landing-page.ts", event: "ORG_REGISTRY_CHANGED_EVENT", scope: "every-window", why: "keeps this window's landing pages current" },
  { file: "features/viewer/hooks/use-worktree-roster-listener.ts", event: "WORKTREE_CHANGED_EVENT", scope: "every-window", why: "re-reads the worktree roster" },
  { file: "features/viewer/lib/agent-list-inputs.ts", event: "agent-list-identity-changed", scope: "every-window", why: "keeps this window's agent identities current" },
  { file: "features/viewer/lib/cli-workspace/transport/terminal-layout-source.ts", event: "TERMINAL_RUNTIME_EVENT", scope: "owning-window", why: "a terminal layout change" },
  { file: "features/viewer/lib/cli-workspace/transport/terminal-layout-source.ts", event: "TERMINAL_LAYOUT_ADMISSION_CHANGED_EVENT", scope: "owning-window", why: "a terminal layout admission" },
  { file: "features/viewer/lib/cli-workspace/transport/terminal-layout-source.ts", event: "TERMINAL_LAYOUT_RESYNC_EVENT", scope: "every-window", why: "no payload; a resync is idempotent" },
  { file: "features/viewer/lib/use-remote-worktree-watch.ts", event: "{eventName}", scope: "main-only", why: "path event (a remote worktree's file change), broadcast until it is routed to one window" },
  { file: "features/viewer/lib/use-scratch-overlay-files.ts", event: "SYNC_WAVE_COMPLETED_EVENT", scope: "every-window", why: "re-reads overlay files" },
  { file: "features/viewer/lib/use-scratch-overlay-files.ts", event: "SCRATCH_USE_CHANGED_EVENT", scope: "every-window", why: "re-reads overlay files" },
  { file: "features/viewer/stores/session-timers-store.ts", event: "SESSION_TIMERS_CHANGED_EVENT", scope: "every-window", why: "re-reads timers this window shows" },
  { file: "features/viewer/stores/session-timers-store.ts", event: "WAKE_DELIVERED_EVENT", scope: "every-window", why: "marks this window's terminals and timers" },
  { file: "features/viewer/stores/session-timers-store.ts", event: "WAKE_OUTCOME_EVENT", scope: "every-window", why: "re-reads timers this window shows" },
  { file: "features/weft/hooks/use-agent-updates.ts", event: "AGENT_MESSAGE_EVENT", scope: "every-window", why: "re-reads agent updates" },
  { file: "features/weft/hooks/use-attention-board.ts", event: "WEFT_ATTENTION_CHANGED_EVENT", scope: "every-window", why: "re-reads the board" },
  { file: "features/weft/hooks/use-needs-you-notifications.ts", event: "AGENT_INBOX_CHANGED_EVENT", scope: "main-only", why: "re-reads the person's needs-you mail for the OS notification (one window notifies)" },
  { file: "features/weft/hooks/use-wv-endorsement-events.ts", event: "WV_ASSERTION_POSTED_EVENT", scope: "every-window", why: "updates this view" },
  { file: "features/weft/hooks/use-wv-endorsement-events.ts", event: "WV_ASSERTION_RATIFIED_EVENT", scope: "every-window", why: "updates this view" },
  { file: "features/weft/hooks/use-wv-endorsement-events.ts", event: "WV_ASSERTION_REVOKED_EVENT", scope: "every-window", why: "updates this view" },
  { file: "features/workspace-chat/hooks/use-workspace-chat.ts", event: "EVENT_NAME", scope: "every-window", why: "re-reads a workspace chat" },
  { file: "features/workspace-chat/hooks/use-workspace-chat.ts", event: "MEDIA_EVENT_NAME", scope: "every-window", why: "re-reads a workspace chat's media" },
  { file: "features/workspace-chat/hooks/use-room-unread-for-you.ts", event: "UPDATED_EVENT", scope: "every-window", why: "re-reads the person's unread per chat room" },
  { file: "features/workspace-chat/hooks/use-room-unread-for-you.ts", event: "VIEWED_EVENT", scope: "every-window", why: "re-reads the person's unread per chat room" },
  { file: "features/workspace/hooks/use-move-workspace-sync.ts", event: "HYDRATE_EVENT", scope: "main-only", why: "moves main's workspace list" },
  { file: "features/workspace/hooks/use-move-workspace-sync.ts", event: "CLEARED_EVENT", scope: "main-only", why: "moves main's workspace list" },
  { file: "features/workspace/hooks/use-move-workspace-sync.ts", event: "PROGRESS_EVENT", scope: "main-only", why: "moves main's workspace list" },
  { file: "shared/hooks/use-agent-message-listener.ts", event: "mcp:agent-message", scope: "every-window", why: "appends to this window's agent chat" },
  { file: "shared/hooks/use-avatar-packs.ts", event: "AVATARS_CHANGED_EVENT", scope: "every-window", why: "re-reads avatars" },
  { file: "shared/hooks/use-avatar-packs.ts", event: "AGENTS_CHANGED_EVENT", scope: "every-window", why: "re-reads avatars" },
  { file: "shared/hooks/use-canvas-render-bridge.ts", event: "canvas:render-request", scope: "main-only", why: "render replies come from main (AC 3); Rust sends the request to main" },
  { file: "shared/hooks/use-managed-session-bridge.ts", event: "mcp:ask-user", scope: "main-only", why: "MCP questions are answered in main" },
  { file: "shared/hooks/use-managed-session-bridge.ts", event: "mcp:ask-user-closed", scope: "main-only", why: "MCP questions are answered in main" },
  { file: "shared/hooks/use-managed-session-bridge.ts", event: "mcp:agent-done", scope: "main-only", why: "managed-session outcomes are recorded once, in main" },
  { file: "shared/hooks/use-managed-session-bridge.ts", event: "pty-exit", scope: "main-only", why: "managed-session deaths are recorded once, in main" },
  { file: "shared/hooks/use-mcp-actions.ts", event: "mcp:reorder-workspace", scope: "main-only", why: "an MCP action on main's viewer (AC 3)" },
  { file: "shared/hooks/use-mcp-actions.ts", event: "mcp:place-terminal-in-tile", scope: "main-only", why: "an agent's new terminal is placed in main's tiles" },
  { file: "shared/hooks/use-mcp-actions.ts", event: "REMOTE_TERMINAL_REVEAL_EVENT", scope: "main-only", why: "an MCP action on main's viewer (AC 3)" },
  { file: "shared/hooks/use-mcp-actions.ts", event: "mcp:set-viewer-state", scope: "main-only", why: "an agent's viewer patch applies to main only (AC 3)" },
  { file: "shared/hooks/use-mcp-actions.ts", event: "CANVAS_APPLIED_EVENT", scope: "main-only", why: "an agent's canvas (mcp:canvas-applied) opens in main's tiles" },
  { file: "shared/hooks/use-mcp-actions.ts", event: "mcp:workspace-retired", scope: "main-only", why: "an MCP action on main's viewer (AC 3)" },
  { file: "shared/hooks/use-mcp-actions.ts", event: "mcp:workspace-close-keep", scope: "main-only", why: "an MCP action on main's viewer (AC 3)" },
  { file: "shared/hooks/use-named-workspace-requests.ts", event: "NAMED_WORKSPACE_REQUEST_EVENT", scope: "main-only", why: "MCP named-workspace requests run against main's store, which replies once" },
  { file: "shared/hooks/use-open-workspace-reveal.ts", event: "OPEN_WORKSPACE_REVEAL_EVENT", scope: "main-only", why: "an MCP reveal (mcp:open-workspace-reveal) acts on main" },
  { file: "shared/hooks/use-role-configs.ts", event: "roles:changed", scope: "every-window", why: "re-reads role configs" },
  { file: "shared/hooks/use-role-configs.ts", event: "sync-wave-completed", scope: "every-window", why: "re-reads role configs" },
  { file: "shared/hooks/use-role-queues.ts", event: "agent-state-changed", scope: "every-window", why: "re-reads role queues" },
  { file: "shared/hooks/use-terminal-activity.ts", event: "TERMINAL_RUNTIME_EVENT", scope: "owning-window", why: "a terminal session's runtime event" },
  { file: "shared/hooks/use-terminal-activity.ts", event: "TERMINAL_LAYOUT_RESYNC_EVENT", scope: "every-window", why: "no payload; a resync is idempotent" },
  { file: "shared/hooks/use-terminal-status-events.ts", event: "terminal-status-update", scope: "owning-window", why: "a terminal session's status" },
  { file: "shared/hooks/use-terminal-status-events.ts", event: "pty-exit", scope: "owning-window", why: "a terminal session exited" },
  { file: "shared/hooks/use-terminal-status-events.ts", event: "pty-osc133", scope: "owning-window", why: "a terminal session's command end" },
  { file: "shared/lib/agent-handshake.ts", event: "mcp:agent-message", scope: "every-window", why: "a launch handshake, in the window that launched" },
  { file: "shared/lib/context-query/subscribe-context.ts", event: "CONTEXT_INDEX_CHANGED_EVENT", scope: "every-window", why: "a satellite loads the content index and must see it change" },
  { file: "shared/lib/pipeline-graph/content-scan-queue.ts", event: "CONTEXT_INDEX_CHANGED_EVENT", scope: "every-window", why: "drops this window's cached lists" },
  { file: "shared/lib/private-terminal-authority.ts", event: "private-authority-retired", scope: "every-window", why: "session-server reconnect: each window drops its authority" },
  { file: "shared/lib/worktree/setup.ts", event: "{worktree-run-*}", scope: "every-window", why: "one run's progress, for the window that started it" },
  { file: "shared/stores/scratch-team-use-store.ts", event: "SCRATCH_USE_CHANGED_EVENT", scope: "every-window", why: "re-reads scratch use" },
  { file: "shared/stores/workspace-archive-store.ts", event: "codesense:workspace-archive-changed", scope: "every-window", why: "keeps the archive state current" },
  { file: "shared/terminal/terminal-manager.ts", event: "pty-exit", scope: "owning-window", why: "a terminal session exited" },
  { file: "shared/terminal/terminal-manager.ts", event: "TERMINAL_STREAMS_LOST_EVENT", scope: "every-window", why: "session-server reconnect: each window reconnects its own streams" },
  { file: "shared/terminal/terminal-manager.ts", event: "{channel}", scope: "this-window", why: "pty-output-stream: one terminal stream's output, emitted to the window that subscribed it" },
  { file: "shared/windows/path-listeners.ts", event: "CONTEXT_FILE_CHANGE_EVENT", scope: "owning-window", why: "Rust routes it here; refreshes this satellite's held tab" },
  { file: "features/shell/lib/pinned-edge-store.ts", event: "WINDOW_PINS_CHANGED_EVENT", scope: "every-window", why: "re-reads this window's own pins after a rename rewrote them" },
  { file: "shared/stores/layout-store-client.ts", event: "CONTEXT_INDEX_CHANGED_EVENT", scope: "every-window", why: "re-reads this window's group heads when the index changes" },
];
