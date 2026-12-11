// SPDX-License-Identifier: MIT
/**
 * Open chat here: a running session shown as a tab in the tile the person is working in, the
 * focused tile of the tiles on screen (else the one focused last, else the first with room). It
 * is the same session, never a copy: one in its workspace's terminal strip moves into that tile
 * (`openTerminalInTile`), and one another tile shows moves from there, so it shows in one place.
 * The Agents list's row menu, an inbox message's sender and `tile_open` with `session:<handle>`
 * all open it here. One layout undo step, by whoever asked.
 */
import { toast } from "sonner";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import type { LayoutActor } from "@/shared/tiling/layout-undo";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { closeTab, openTab } from "@/shared/tiling/tile-tabs";

import { terminalTileKeyOf } from "./session-of-agent-key";
import {
  actingTabTileOf,
  recordTileLayoutChange,
  tileForNewTab,
  tileLayoutOf,
  tileNameOf,
} from "./tile-key-actions";
import { openTerminalInTile } from "./tile-terminals";

export type OpenHere =
  | { status: "opened"; tab: string; tileId: string; group: string }
  | { status: "refused"; reason: string };

/** Shows the running session `who` (its handle, or its session id) as a tab of the tile the
 *  person works in, moving it from wherever it shows. */
export function openSessionHere(who: string, by: LayoutActor = { kind: "person" }): OpenHere {
  const rows = useInboxSessionsStore.getState().sessions;
  const row = rows?.find((r) => r.handle === who || r.sessionId === who);
  if (!row?.sessionId || row.state === "exited") {
    return { status: "refused", reason: `${who} isn't running; see list_sessions` };
  }
  const teamKey = getActiveTeamKey();
  const key = terminalTileKeyOf(row.sessionId, rows);
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const holder = cellHoldingTab(cells, key);
  const into = actingTabTileOf(teamKey) ?? tileForNewTab(teamKey, key);
  if (!into) return { status: "refused", reason: "There's no tile with room to open it in." };
  const before = tileLayoutOf(teamKey);
  if (holder !== null) {
    // Shown in a tile already: it moves to this one, or shows where it is.
    useTileCellTabs
      .getState()
      .update(teamKey, (c) =>
        openTab(holder === into ? c : closeTab(c, holder, key).cells, into, key),
      );
  } else {
    const ref = tileRefOfKey(key) ?? { kind: "shell", tabId: row.sessionId };
    const opened = openTerminalInTile(teamKey, ref, { cell: into }, rows);
    if (opened.status === "refused") return opened;
  }
  recordTileLayoutChange(teamKey, before, by);
  return { status: "opened", tab: key, tileId: into, group: tileNameOf(teamKey, into) };
}

/** Open chat here from a click: `openSessionHere` by the person, saying why when it can't. */
export function openChatHere(who: string): void {
  const opened = openSessionHere(who);
  if (opened.status === "refused") toast(opened.reason);
}
