// SPDX-License-Identifier: MIT
/**
 * What going to an agent does: a click on a roster entry, or a quick look. Only the person's
 * own gesture moves their view; nothing here runs on its own.
 *
 * - **Presence on, and the agent has acted in a tile:** switch to that tile's workspace, focus the
 *   tile, and ask the cursors to land on the agent ({@link requestPresenceLanding}): its chat opens
 *   docked at its cursor once that is drawn.
 * - **Otherwise:** go to where its session is open, its chat or CLI tile, through the Live row's
 *   own path (`goToSession`), so a waiting agent's pinned ask is what the person lands on. When no
 *   tab holds it, the tile it last acted in, if any.
 *
 * `goToPlanOf` is pure; `goToRosterEntry` carries the plan out.
 */
import { create } from "zustand";

import { goToSession, type GoOutcome } from "@/features/agents-live/lib/go-to-session";
import {
  readPlaceInput,
  selectSessionPlace,
  type SessionPlace,
} from "@/features/agents-live/lib/session-place";
import { projectedSession } from "@/features/viewer/lib/agent-list-projection";
import { activateAndFocusTrayWorkspace } from "@/features/viewer/lib/focus-cascade";
import { focusTileCell } from "@/features/viewer/lib/tile-key-actions";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import type { AgentSessionRow } from "@/tauri/commands";

import { locationOf, readTileHome } from "./presence-location";
import type { AgentPresence } from "./presence-model";
import type { RosterEntry } from "./presence-roster";

/** Where the agent of `row` is now: the tile it acted in, else where its session is open. */
export function locateAgent(row: AgentSessionRow, presence: AgentPresence | null) {
  const place = selectSessionPlace(readPlaceInput(row, getActiveTeamKey(), null));
  return locationOf({ tile: presence?.tile ?? null, place, tileHome: readTileHome });
}

/** Where `session` is open now, read at the click. */
export function sessionPlaceOf(session: string): SessionPlace {
  const row = projectedSession(session);
  return row
    ? selectSessionPlace(readPlaceInput(row, getActiveTeamKey(), null))
    : { kind: "no-tab" };
}

/** What a go-to reads of a roster entry. */
type GoToEntry = Pick<RosterEntry, "location" | "presenceOn" | "currentSession">;

export type GoToPlan =
  | {
      kind: "presence";
      session: string;
      teamKey: string;
      workspaceId: string | null;
      scopeId: string;
      cell: string;
    }
  | { kind: "session"; session: string; fallback: TilePlace | null }
  | { kind: "none" };

interface TilePlace {
  teamKey: string;
  workspaceId: string | null;
  scopeId: string;
  cell: string;
}

export function goToPlanOf(entry: GoToEntry): GoToPlan {
  const at = entry.location;
  const tile =
    at.teamKey && at.scopeId && at.cell
      ? { teamKey: at.teamKey, workspaceId: at.workspaceId, scopeId: at.scopeId, cell: at.cell }
      : null;
  if (entry.presenceOn && at.source === "action" && tile) {
    return { kind: "presence", session: entry.currentSession, ...tile };
  }
  if (at.source === "none" && !tile) return { kind: "none" };
  return { kind: "session", session: entry.currentSession, fallback: tile };
}

/** The latest request for the presence overlay to land on an agent. */
export const usePresenceLanding = create<{ session: string | null; at: number }>(() => ({
  session: null,
  at: 0,
}));

function requestPresenceLanding(session: string): void {
  usePresenceLanding.setState({ session, at: Date.now() });
}

/** Withdraws a landing still pending on `session`: the cursors no longer act on it. */
export function cancelPresenceLanding(session: string): void {
  if (usePresenceLanding.getState().session === session)
    usePresenceLanding.setState({ session: null, at: 0 });
}

function openTile(plan: TilePlace) {
  if (plan.workspaceId) activateAndFocusTrayWorkspace(plan.teamKey, plan.workspaceId);
  focusTileCell(plan.scopeId, plan.cell);
}

/** Carries out `entry`'s plan. `placeOf` resolves the session's place now, at the click. */
export function goToRosterEntry(
  entry: GoToEntry,
  placeOf: (session: string) => SessionPlace,
): GoOutcome | "none" {
  const plan = goToPlanOf(entry);
  switch (plan.kind) {
    case "presence":
      openTile(plan);
      requestPresenceLanding(plan.session);
      return "went";
    case "session": {
      const outcome = goToSession(placeOf(plan.session));
      if (outcome !== "needs-view" || !plan.fallback) return outcome;
      openTile(plan.fallback);
      return "went";
    }
    case "none":
      return "none";
  }
}
