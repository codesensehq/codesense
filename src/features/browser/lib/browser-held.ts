// SPDX-License-Identifier: MIT
/**
 * Whether a Browser tab is still in a tile: a tab of a cell or a cell itself, in any tree, or in a
 * group a span covers, or parked in the bottom bar. A tab in none of them was closed, and its page
 * goes. While it is held, the keep-alive never unloads its body, so switching away and back keeps
 * the page as it was.
 */
import { heldTileKeys } from "@/features/viewer/lib/tile-terminals";
import { coveredTileKeys } from "@/features/viewer/lib/tile-span-stack";
import { minimizedTileKeys } from "@/shared/stores/layout-store-client";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { registerKeepPredicate } from "@/shared/tiling/tile-keep-alive";

export function isBrowserTabHeld(key: string): boolean {
  const byTeam = useTileCellTabs.getState().byTeam;
  for (const cells of Object.values(byTeam))
    for (const tabs of cells.values()) if (tabs.keys.includes(key)) return true;
  const held = heldTileKeys(useViewerStore.getState(), byTeam);
  for (const keys of held.byTeam.values()) if (keys.has(key)) return true;
  return coveredTileKeys().has(key) || minimizedTileKeys().has(key);
}

registerKeepPredicate((key) => key.startsWith("browser:") && isBrowserTabHeld(key));
