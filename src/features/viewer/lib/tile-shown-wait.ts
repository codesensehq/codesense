// SPDX-License-Identifier: MIT
/**
 * Waiting on a terminal opened into a tile: a drop of a workspace's terminal and a new shell or
 * agent opened into a tile both record their one layout undo step only once the tile shows the
 * terminal. The wait follows the viewer store and the window's tile tabs, and gives up when the
 * terminal's place in the tiles goes (its host rejected the move) or after a time.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  activeForegroundLayout,
  selectTerminalPlace,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { tileLayoutOf } from "./tile-key-actions";

/** How long a terminal's tile may take to show it before the wait is given up. */
export const TERMINAL_SHOWN_WITHIN_MS = 5000;

/**
 * Calls `done(true)` once `holds()` is true of the viewer store and the tile tabs, at once when it
 * already is; `done(false)` once `gone()` is, or after `within` ms.
 */
export function onceTiles(
  holds: () => boolean,
  done: (held: boolean) => void,
  {
    gone = () => false,
    within = TERMINAL_SHOWN_WITHIN_MS,
  }: { gone?: () => boolean; within?: number } = {},
): void {
  if (holds()) return done(true);
  const stop = (held: boolean) => {
    clearTimeout(timer);
    offViewer();
    offCells();
    done(held);
  };
  const timer = setTimeout(() => stop(false), within);
  const check = () => {
    if (gone()) stop(false);
    else if (holds()) stop(true);
  };
  const offViewer = useViewerStore.subscribe(check);
  const offCells = useTileCellTabs.subscribe(check);
}

/**
 * Calls `done(true)` once the terminal `key` opened into `teamKey`'s tiles shows: its host has
 * tagged it tiled, which comes after the open, and the tiles hold it, a tab of `cell` or its own
 * tile when `cell` is null. `done(false)` when its host rejects the move, which takes the key back
 * out of the tile, or after `TERMINAL_SHOWN_WITHIN_MS`.
 */
export function onceTerminalShown(
  teamKey: string,
  key: string,
  cell: string | null,
  done: (shown: boolean) => void,
): void {
  const placed = () => {
    if (cell !== null) return tabsOf(tileLayoutOf(teamKey).cells, cell).keys.includes(key);
    const stored = activeForegroundLayout(useViewerStore.getState(), teamKey)?.root ?? null;
    return leafWorkspaceIds(stored).includes(key);
  };
  const shown = () => {
    const rows = useInboxSessionsStore.getState().sessions;
    const place = selectTerminalPlace(useViewerStore.getState(), key, (k) =>
      runningSessionOfAgentKey(k, rows),
    );
    if (place !== "tile") return false;
    return cell !== null || leafWorkspaceIds(tileLayoutOf(teamKey).tree).includes(key);
  };
  onceTiles(() => placed() && shown(), done, { gone: () => !placed() });
}
