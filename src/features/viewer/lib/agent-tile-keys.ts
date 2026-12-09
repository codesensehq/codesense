// SPDX-License-Identifier: MIT
/**
 * ⌘I with tiles on: an agent moved into a tile is in no workspace, so today's flip finds no
 * active tab for it. The focused tile answers instead: its shown agent tab flips between its
 * chat and its CLI, and no other tile changes. ⌘⇧H and ⌘⇧U act on its home workspace's story.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { queryShown } from "@/shared/lib/warm-scopes";
import { storyDocOf } from "@/shared/lib/story-doc";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectSessionHome, useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import {
  agentTileViewOverride,
  chooseAgentTileView,
  flipAgentTile,
} from "../stores/agent-tile-view";
import { flashBlockedNav, flashBlockedNavForWorkspace } from "./blocked-nav-cue";
import { isRunningAgent } from "./hand-agents";
import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { focusedTileOf } from "./tile-key-actions";
import { scopeHoldingCell, type TileScopeId } from "./tile-scope";

/**
 * Flips the focused tile's agent tab. True when a tile is focused, so the key is the tile's:
 * a tile whose shown tab is no running agent (a file being edited, a shell, a diff) leaves it
 * inert while it holds the keyboard. An agent tile flips while its agent's running state is still
 * loading (its chat shows once the session is live); one with no live session to flip (the
 * session list not read yet, or the agent exited) gets the blocked-key cue. False with tiles off,
 * no tile focused, a workspace leaf focused, whose active tab today's flip finds, or a tile that
 * is not an agent's named only by the last focus while the keyboard is elsewhere.
 */
export function flipFocusedAgentTile(teamKey = getActiveTeamKey()): boolean {
  const cell = focusedTileOf(keyboardScopeOf(teamKey));
  if (!cell) return false;
  if (useViewerStore.getState().workspaces[teamKey]?.some((ws) => ws.id === cell)) return false;
  const tabs = tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell);
  const key = tabs.active;
  if (tileKindOf(key) !== "agent") return keyboardIn(cell, tabs.keys);
  const sessionId = runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
  const state = useAgentStateStore.getState();
  if (sessionId && isRunningAgent(state, sessionId)) flipAgentTile(key, sessionId);
  else if (sessionId && agentStateUnread(state, sessionId)) flipOnceLive(key, sessionId);
  else flashBlockedNav(queryShown(`[data-tile-frame="${CSS.escape(cell)}"]`), "pulse");
  return true;
}

/** ⌘I on an agent tile whose agent's running state is still being read: its chat shows once the
 *  agent runs, and a second press before then keeps the CLI. Nothing under an override. */
function flipOnceLive(key: string, sessionId: string): void {
  if (agentTileViewOverride(key)) return;
  const waiting = useAgentInboxRailStore.getState().pending[sessionId] === true;
  chooseAgentTileView(key, sessionId, waiting ? "cli" : "chat", "focus");
  if (!waiting) useAgentInboxRailStore.getState().markOpenedAsAgent(sessionId);
}

/** Whether the agent state has said nothing about `sessionId` yet: it is still being read. */
function agentStateUnread(
  state: ReturnType<typeof useAgentStateStore.getState>,
  sessionId: string,
): boolean {
  return (
    !state.bySession[sessionId] &&
    !state.activityBySession[sessionId] &&
    !state.exitBySession[sessionId] &&
    !state.processAgentBySession[sessionId]
  );
}

/**
 * ⌘⇧H on a running agent's tab or tile, for the story of `workspaceId`: on its chat the story's
 * sheet opens or closes; on its CLI the chat shows (`showChat`) with the sheet open. With
 * `showChat` null the view is held on the CLI, so the key gets the blocked-nav cue.
 */
export function toggleStoryInChat(
  workspaceId: string,
  onChat: boolean,
  showChat: (() => void) | null,
): void {
  const viewer = useViewerStore.getState();
  if (onChat) viewer.toggleStorySheet(workspaceId);
  else if (!showChat) flashBlockedNavForWorkspace(workspaceId, "pulse");
  else {
    viewer.toggleStorySheet(workspaceId, true);
    showChat();
  }
}

/**
 * ⌘⇧H (`toggle`) or ⌘⇧U (`viewer`) on the focused agent tile, for its home workspace's story:
 * `toggle` opens or closes the story in the tile's chat, flipping a tile on its CLI to the chat
 * with the story open; `viewer`, or an agent not running, opens it in the viewer. A home that is
 * no story or epic, or a tile held on its CLI, gets the blocked-nav cue. True when the key was
 * the tile's; false with tiles off, no agent tile focused, or a workspace leaf focused (the
 * active tab's keys).
 */
export function storyKeyOnFocusedAgentTile(
  action: "toggle" | "viewer",
  teamKey = getActiveTeamKey(),
): boolean {
  const cell = focusedTileOf(teamKey);
  if (!cell) return false;
  const viewer = useViewerStore.getState();
  if (viewer.workspaces[teamKey]?.some((ws) => ws.id === cell)) return false;
  const key = tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell).active;
  if (tileKindOf(key) !== "agent") return false;
  const sessionId = runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
  const home = sessionId ? selectSessionHome(viewer, sessionId) : undefined;
  const doc = storyDocOf(home?.workspace);
  if (!sessionId || !home || !doc) {
    flashBlockedNavForWorkspace(home?.workspaceId, "pulse");
    return true;
  }
  if (action === "viewer" || !isRunningAgent(useAgentStateStore.getState(), sessionId)) {
    viewer.openStoryDocForTeam(home.teamKey, doc);
    return true;
  }
  // The tile shows its override while one is set, else its session's chat state.
  const override = agentTileViewOverride(key);
  const shown = useAgentInboxRailStore.getState().bySession[sessionId]?.shown === true;
  toggleStoryInChat(
    home.workspaceId,
    (override ?? (shown ? "chat" : "cli")) === "chat",
    override ? null : () => chooseAgentTileView(key, sessionId, "chat", "focus"),
  );
  return true;
}

/** The scope of `teamKey`'s tiles whose tree holds keyboard focus: the own tree of a workspace a
 *  slot area shows, else the team's foreground. */
function keyboardScopeOf(teamKey: string): TileScopeId {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const frame = active?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame;
  const body = active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const cell = frame ?? (body === undefined ? null : (cellHoldingTab(cells, body) ?? body));
  return cell ? scopeHoldingCell(useViewerStore.getState(), teamKey, cell) : teamKey;
}

/** The workspace a slot area shows whose own tree holds keyboard focus: the one ⌘I flips the
 *  active tab of, rather than the team's active workspace. Null when focus is anywhere else. */
export function keyboardWorkspaceOf(teamKey = getActiveTeamKey()): Workspace | null {
  const scope = keyboardScopeOf(teamKey);
  if (scope === teamKey) return null;
  const workspaces = useViewerStore.getState().workspaces[teamKey] ?? [];
  return workspaces.find((ws) => workspaceKey(teamKey, ws) === scope) ?? null;
}

/** Whether keyboard focus is in the tile `cell`: its frame, or the body of one of its tabs. */
function keyboardIn(cell: string, keys: readonly string[]): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  if (active?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame === cell) return true;
  const body = active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
  return body !== undefined && keys.includes(body);
}
