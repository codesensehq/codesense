// SPDX-License-Identifier: MIT
/**
 * With tiles on, the Context nav follows the person's focus: focusing a file's tile, or showing
 * another tab in the focused tile, or in the file area, selects that file's row and scrolls the
 * tree to it. Only the person's focus moves the nav. An agent's open that takes no focus runs
 * inside `withoutNavFollow`, so the tab it adds, even where it shows, leaves the nav alone.
 */
import { useEffect } from "react";

import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useNavFollowedFile } from "@/shared/stores/nav-followed-file";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { tileKeysOn } from "./tile-key-actions";
import { navPathOfTileKey } from "./nav-path-of-tile-key";

let muted = 0;

/** Runs `open`, an agent's unasked open, with the nav not following what it changes. */
export function withoutNavFollow<T>(open: () => T): T {
  muted += 1;
  try {
    return open();
  } finally {
    muted -= 1;
  }
}

/** The row last clicked in the nav, and when: the focus its open moves into the file's tile lands
 *  a moment after the click, and is not a reason to reveal a row the person just clicked. */
let clicked: { path: string; at: number } | null = null;
const CLICK_SETTLES_MS = 1500;

/** A click on a nav row: `open` runs without the nav following what it focuses, and the row is the
 *  nav's selection, with tiles on. */
export function selectNavClick(teamKey: string, filePath: string, open: () => void): void {
  if (!tileKeysOn()) return open();
  withoutNavFollow(open);
  clicked = { path: filePath, at: Date.now() };
  useNavFollowedFile.getState().setFollowed(teamKey, filePath);
}

/** The key `teamKey`'s focused tile shows, with its cell, or null with no tile focused. */
function focusedTileTab(teamKey: string): { cell: string; key: string } | null {
  const cell = focusOfTeam(useTileFocus.getState().byTeam, teamKey).focused;
  if (!cell) return null;
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  return { cell, key: tabsOf(cells, cell).active };
}

/** Follows the person's focus into `teamKey`'s nav while `on`: the team on screen, with tiles on.
 *  Nothing is revealed when it starts; only a change after. */
export function useNavFollow(teamKey: string, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const follow = (key: string) => {
      if (muted > 0) return;
      const path = navPathOfTileKey(key, teamKey);
      if (!path) return;
      if (clicked?.path === path && Date.now() - clicked.at < CLICK_SETTLES_MS) return;
      if (useViewerStore.getState().revealInNav(teamKey, path))
        useNavFollowedFile.getState().setFollowed(teamKey, path);
    };
    let shown = focusedTileTab(teamKey);
    const stops = [
      useTileFocus.subscribe(() => {
        const now = focusedTileTab(teamKey);
        const moved = now && now.cell !== shown?.cell;
        shown = now;
        if (moved) follow(now.key);
      }),
      useTileCellTabs.subscribe(() => {
        const now = focusedTileTab(teamKey);
        const changed = now && now.cell === shown?.cell && now.key !== shown.key;
        shown = now;
        if (changed) follow(now.key);
      }),
      useViewerStore.subscribe((state, prev) => {
        const { active } = state.fileArea;
        if (active && active !== prev.fileArea.active) follow(active);
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, [teamKey, on]);
}
