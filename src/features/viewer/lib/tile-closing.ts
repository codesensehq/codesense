// SPDX-License-Identifier: MIT
import { create } from "zustand";

/**
 * The workspace tiles about to close: each one's last tab went from every host layout with no
 * close asked in this window, and the empty-tile rule (`use-empty-workspace-tile-close.ts`) waits
 * out its settle window before it counts that as an end. Meanwhile the tile draws no empty body,
 * so a tile that closes never shows one first. A tile that could not close (the only one, or one
 * beside only docs) is never marked, nor is one whose tab turned up elsewhere.
 */
const useClosingTiles = create<{ keys: ReadonlySet<string> }>(() => ({ keys: new Set() }));

const keyOf = (teamKey: string, workspaceId: string) => `${teamKey}\n${workspaceId}`;

/** Marks the workspace tile `workspaceId` of `teamKey` as about to close, or no longer. */
export function setTileClosing(teamKey: string, workspaceId: string, closing: boolean): void {
  const key = keyOf(teamKey, workspaceId);
  const { keys } = useClosingTiles.getState();
  if (keys.has(key) === closing) return;
  const next = new Set(keys);
  if (closing) next.add(key);
  else next.delete(key);
  useClosingTiles.setState({ keys: next });
}

/** Whether the workspace tile `workspaceId` of `teamKey` is about to close. */
export function useTileClosing(teamKey: string, workspaceId: string): boolean {
  return useClosingTiles((s) => s.keys.has(keyOf(teamKey, workspaceId)));
}
