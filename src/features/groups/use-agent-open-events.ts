// SPDX-License-Identifier: MIT
/**
 * Hears the two events an agent's `tile_open` sends the landing window and shows them. The tile
 * itself arrives through the group file's own delta, so these only mark and tell:
 *
 * - `tiles:agent-opened`: marks the tab (`agent-opens-store.ts`) and posts one status line,
 *   "<agent> opened <tile> · Show", with Undo for the layout. Show is the person's own focus on
 *   the tile; the open itself never moves focus. An open landing as a tab of an existing tile
 *   (`join`) wrote nothing to the file, since a tile's tabs live in the window: this adds it, to
 *   the agent's own tile behind the tab it shows, or to the focused tile.
 * - `tiles:pin-first`: asks the person to pin a ref from another context repo, which nothing was
 *   written for (`PinFirstDialog`).
 *
 * With the tiles flag off nothing listens.
 */
import { useEffect } from "react";

import {
  holdsTileTab,
  tileNameOf,
  openKeyInTiles,
  recordTileLayoutChange,
  tileLayoutOf,
  tryOpenKeyInTiles,
  undoTileLayout,
} from "@/features/viewer/lib/tile-key-actions";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { cellHoldingTab, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { openTab } from "@/shared/tiling/tile-tabs";
import { listenScoped } from "@/shared/windows/listen-scoped";
import {
  TILES_AGENT_OPENED_EVENT,
  TILES_PIN_FIRST_EVENT,
  type TilesAgentOpenedPayload,
  type TilesPinFirstPayload,
} from "@/tauri/events";

import { useAgentOpensStore } from "./agent-opens-store";
import { asAgent } from "@/shared/lib/unasked-focus";

/** The undo key the status line's Undo shows. */
const UNDO_KEY_HINT = formatKeystrokeDisplay("CmdOrCtrl+Alt+Z");

/** Adds a joined open's tab without moving focus or switching workspace: to `cell` behind the
 *  tab it shows, so the agent stays in view, or with no cell to the focused tile. A tab some
 *  tile already holds stays where it is. The layout undo records it as `agent`'s step. */
function joinAgentOpen(
  teamKey: string,
  tileKey: string,
  cell: string | null,
  agent: string,
  activate: boolean,
): void {
  const by = { kind: "agent", id: agent } as const;
  if (cell === null) {
    tryOpenKeyInTiles(teamKey, tileKey, { focus: false, by, activate });
    return;
  }
  const before = tileLayoutOf(teamKey);
  useTileCellTabs
    .getState()
    .update(teamKey, (cells) =>
      cellHoldingTab(cells, tileKey) === null ? openTab(cells, cell, tileKey, { activate }) : cells,
    );
  recordTileLayoutChange(teamKey, before, by);
}

/** How long the window waits for an open's tab to reach its tree before it gives up focusing it. */
const FOCUS_WAIT_MS = 2000;

/**
 * Focuses `tileKey` where it opened, once the window's tree holds it: the group file the agent's
 * open wrote reaches the window a moment after this event. Only for an open the person asked to
 * be taken to (`focus`); it gives up quietly if the tab never arrives.
 */
function focusOpened(
  teamKey: string,
  tileKey: string,
  agentTile: string | null,
  deadline = Date.now() + FOCUS_WAIT_MS,
): void {
  if (holdsTileTab(teamKey, tileKey)) {
    // Asked for through the agent: it lands where the keyboard is free, or from the agent's tile.
    asAgent(() => void openKeyInTiles(teamKey, tileKey), agentTile);
    return;
  }
  if (Date.now() > deadline) return;
  requestAnimationFrame(() => focusOpened(teamKey, tileKey, agentTile, deadline));
}

function onAgentOpened(opened: TilesAgentOpenedPayload): void {
  const { tileKey, landing, agent } = opened;
  if (opened.join)
    joinAgentOpen(
      opened.teamKey ?? getActiveTeamKey(),
      tileKey,
      opened.cell ?? null,
      agent,
      // Shown only when the engine let this agent move the person's view.
      opened.activate === true,
    );
  useAgentOpensStore.getState().mark(tileKey, { agent, landing });
  const teamKey = opened.teamKey ?? getActiveTeamKey();
  if (opened.focus === true) focusOpened(teamKey, tileKey, opened.agentTile ?? null);
  postStatusLine({
    kind: "offer",
    text: `${agent} opened ${tileNameOf(teamKey, tileKey)}`,
    action: { label: "Show", run: () => void openKeyInTiles(teamKey, tileKey) },
    secondary: {
      label: "Undo",
      keyHint: UNDO_KEY_HINT,
      run: () => void undoTileLayout(teamKey),
    },
  });
}

function onPinFirst({ tileKey, repo, agent }: TilesPinFirstPayload): void {
  useAgentOpensStore.getState().askPin({ tileKey, repo, agent });
}

/** Mount once at the app root. */
export function useAgentOpenEvents(): void {
  useEffect(() => {
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    void (async () => {
      if (!(await tilesEnabled())) return;
      const handlers = [
        listenScoped<TilesAgentOpenedPayload>(
          TILES_AGENT_OPENED_EVENT,
          "this-window",
          (event) => onAgentOpened(event.payload),
          () => true,
        ),
        listenScoped<TilesPinFirstPayload>(
          TILES_PIN_FIRST_EVENT,
          "this-window",
          (event) => onPinFirst(event.payload),
          () => true,
        ),
      ];
      for (const pending of handlers) {
        void pending
          .then((unlisten) => {
            if (disposed) safeUnlisten(unlisten);
            else unlisteners.push(unlisten);
          })
          .catch(() => {});
      }
    })();
    return () => {
      disposed = true;
      unlisteners.forEach(safeUnlisten);
    };
  }, []);
}
