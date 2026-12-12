// SPDX-License-Identifier: MIT
/**
 * Where an agent is, for the roster and its go-to: the team, workspace and tile where it last
 * acted, else where its session is open. An action event names its tile by frame id (an app or
 * dashboard page) or by host tile key; {@link readTileHome} resolves either through the live frame
 * registry and the team's tile cells, at the moment it is asked. An agent that has not acted in a
 * tile is where its session's tab is ({@link SessionPlace}). `locationOf` is pure over both.
 */
import { findLiveFrame } from "@/features/dashboard/lib/frame-lifecycle";
import type { SessionPlace } from "@/features/agents-live/lib/session-place";
import { scopeHoldingCell } from "@/features/viewer/lib/tile-scope";
import { workspaceOfTab } from "@/features/workspaces-nav/lib/workspace-reveal-request";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

/** The tile a frame id or host tile key is in: its team, the tree (scope) and cell holding it,
 *  and the workspace that cell belongs to. */
export interface TileHome {
  teamKey: string;
  scopeId: string;
  cell: string;
  tileKey: string;
  workspaceId: string | null;
}

export interface PresenceLocation {
  teamKey: string | null;
  workspaceId: string | null;
  /** The host tile key: the tile it acted in, or the tile holding its session. */
  tileKey: string | null;
  /** The tree and cell holding that tile, when known, to focus it. */
  scopeId: string | null;
  cell: string | null;
  /** `action`: where it last acted. `session`: where its session is open. `window`: another
   *  window holds it. `none`: neither is known (headless, offline, or not open). */
  source: "action" | "session" | "window" | "none";
}

const NOWHERE: PresenceLocation = {
  teamKey: null,
  workspaceId: null,
  tileKey: null,
  scopeId: null,
  cell: null,
  source: "none",
};

/** The location of an agent whose last action named `tile` (null when it has not acted), with
 *  `place` where its session is, and `tileHome` resolving a tile. */
export function locationOf(input: {
  tile: string | null;
  place: SessionPlace | null;
  tileHome: (tile: string) => TileHome | null;
}): PresenceLocation {
  const home = input.tile ? input.tileHome(input.tile) : null;
  if (home) {
    return {
      teamKey: home.teamKey,
      workspaceId: home.workspaceId,
      tileKey: home.tileKey,
      scopeId: home.scopeId,
      cell: home.cell,
      source: "action",
    };
  }
  const place = input.place;
  if (place?.kind === "tab") {
    return {
      teamKey: place.teamKey,
      workspaceId: place.workspaceId,
      tileKey: place.tileKey,
      scopeId: null,
      cell: null,
      source: "session",
    };
  }
  if (place?.kind === "window") return { ...NOWHERE, tileKey: place.tileKey, source: "window" };
  return NOWHERE;
}

/** Where `tile` is now: a frame id resolves to the tile key its frame is mounted for, in the team
 *  that mounts it; a host tile key is looked up in every team's cells. Null when no open tree
 *  holds it. */
export function readTileHome(tile: string): TileHome | null {
  const frame = findLiveFrame((f) => f.frameId === tile);
  const tileKey = frame ? (frame.panelId ?? null) : tile;
  if (!tileKey) return null;
  const byTeam = useTileCellTabs.getState().byTeam;
  const teams = frame?.teamKey ? [frame.teamKey] : Object.keys(byTeam);
  const viewer = useViewerStore.getState();
  for (const teamKey of teams) {
    const cells = cellsOfTeam(byTeam, teamKey);
    const cell = cells.has(tileKey) ? tileKey : cellHoldingTab(cells, tileKey);
    if (!cell) continue;
    const scopeId = scopeHoldingCell(viewer, teamKey, cell);
    return { teamKey, scopeId, cell, tileKey, workspaceId: workspaceOfTab(teamKey, scopeId, cell) };
  }
  return null;
}
