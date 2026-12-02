// SPDX-License-Identifier: MIT
/**
 * ⌘I with tiles on: an agent moved into a tile is in no workspace, so today's flip finds no
 * active tab for it. The focused tile answers instead: its shown agent tab flips between its
 * chat and its CLI, and no other tile changes. ⌘⇧H and ⌘⇧U act on its home workspace's story.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { storyDocOf } from "@/shared/lib/story-doc";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectSessionHome, useViewerStore } from "@/shared/stores/viewer-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { chooseAgentTileView, flipAgentTile } from "../stores/agent-tile-view";
import { flashBlockedNavForWorkspace } from "./blocked-nav-cue";
import { isRunningAgent } from "./hand-agents";
import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { focusedTileOf } from "./tile-key-actions";

/**
 * Flips the focused tile's agent tab. True when a tile is focused, so the key is the tile's:
 * a tile whose shown tab is no running agent (a file being edited, a shell, a diff) leaves it
 * inert while it holds the keyboard. False with tiles off, no tile focused, a workspace leaf
 * focused, whose active tab today's flip finds, or a tile that is not an agent's named only by
 * the last focus while the keyboard is elsewhere.
 */
export function flipFocusedAgentTile(teamKey = getActiveTeamKey()): boolean {
  const cell = focusedTileOf(teamKey);
  if (!cell) return false;
  if (useViewerStore.getState().workspaces[teamKey]?.some((ws) => ws.id === cell)) return false;
  const tabs = tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell);
  const key = tabs.active;
  if (tileKindOf(key) !== "agent") return keyboardIn(cell, tabs.keys);
  const sessionId = runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
  if (sessionId && isRunningAgent(useAgentStateStore.getState(), sessionId))
    flipAgentTile(key, sessionId);
  return true;
}

/**
 * ⌘⇧H (`toggle`) or ⌘⇧U (`viewer`) on the focused agent tile, for its home workspace's story:
 * `toggle` opens or closes the story in the tile's chat, flipping a tile on its CLI to the chat
 * with the story open; `viewer` opens it in the viewer. A home that is no story or epic gets the
 * blocked-nav cue. True when the key was the tile's; false with tiles off, no agent tile
 * focused, or a workspace leaf focused (the active tab's keys).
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
  if (action === "viewer") {
    viewer.openStoryDocForTeam(home.teamKey, doc);
    return true;
  }
  if (useAgentInboxRailStore.getState().bySession[sessionId]?.shown) {
    viewer.toggleStorySheet(home.workspaceId);
  } else {
    viewer.toggleStorySheet(home.workspaceId, true);
    chooseAgentTileView(key, sessionId, "chat", "focus");
  }
  return true;
}

/** Whether keyboard focus is in the tile `cell`: its frame, or the body of one of its tabs. */
function keyboardIn(cell: string, keys: readonly string[]): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  if (active?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame === cell) return true;
  const body = active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
  return body !== undefined && keys.includes(body);
}
