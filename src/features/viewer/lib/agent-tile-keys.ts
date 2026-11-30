// SPDX-License-Identifier: MIT
/**
 * ⌘I with tiles on: an agent moved into a tile is in no workspace, so today's flip finds no
 * active tab for it. The focused tile answers instead: its shown agent tab flips between its
 * chat and its CLI, and no other tile changes.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { flipAgentTile } from "../stores/agent-tile-view";
import { isRunningAgent } from "./hand-agents";
import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { focusedTileOf } from "./tile-key-actions";

/**
 * Flips the focused tile's agent tab. True when a tile is focused, so the key is the tile's:
 * a tile whose shown tab is no running agent (a file being edited, a shell, a diff) leaves it
 * inert. False with tiles off, no tile focused, or a workspace leaf focused, whose active tab
 * today's flip finds.
 */
export function flipFocusedAgentTile(teamKey = getActiveTeamKey()): boolean {
  const cell = focusedTileOf(teamKey);
  if (!cell) return false;
  if (useViewerStore.getState().workspaces[teamKey]?.some((ws) => ws.id === cell)) return false;
  const key = tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell).active;
  if (tileKindOf(key) !== "agent") return true;
  const sessionId = runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
  if (sessionId && isRunningAgent(useAgentStateStore.getState(), sessionId))
    flipAgentTile(key, sessionId);
  return true;
}
