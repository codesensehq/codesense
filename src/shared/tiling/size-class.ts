// SPDX-License-Identifier: MIT
/**
 * The one size table for tiles. Every tile, the agent tiles, the agent tab and the chat overlay
 * read their breakpoints here, so there is one set of thresholds, not one per reader
 * (`size-class.guard.test.ts` fails on a second copy in tile code).
 *
 * A tile under 320 px wide is `xs` (a width under the 250 px floor is still `xs`: the floor is the
 * width solver's, not a class), and under 360 px tall is `short`. A class is one interned object,
 * so a reader compares by identity and a size that stays in its class changes nothing.
 */

/** Under this width a tile is `xs`. */
export const TILE_XS_BELOW_PX = 320;
/** Under this height a tile is `short`. */
export const TILE_SHORT_BELOW_PX = 360;
/** No tile is drawn narrower: past it the nav collapses, then the smallest tile folds to a rail. */
export const TILE_FLOOR_PX = 250;
/** A folded tile's width. */
export const TILE_RAIL_PX = 30;
/** No dedicated pane (the right bar) is drawn narrower while it is open beside the tiles. */
export const PANE_FLOOR_PX = 220;
/** Under this bar row (the width the tiles and the bar share) the bar folds to its rail. */
export const PANE_FOLD_BELOW_PX = 500;
/** Under this width a tab bar drops the folders from its tabs' names. */
export const TAB_FOLDERS_BELOW_PX = 420;
/** Under this width the agent tab folds Summary, Editor and Diff into ⋯. */
export const AGENT_BAR_FOLD_BELOW_PX = 480;
/** Under this width the agent tab folds the tabs that don't fit into +N. */
export const AGENT_BAR_OVERFLOW_BELOW_PX = 560;

export interface TileSizeClass {
  readonly xs: boolean;
  readonly short: boolean;
}

export const FULL_SIZE: TileSizeClass = Object.freeze({ xs: false, short: false });
const XS: TileSizeClass = Object.freeze({ xs: true, short: false });
const SHORT: TileSizeClass = Object.freeze({ xs: false, short: true });
const XS_SHORT: TileSizeClass = Object.freeze({ xs: true, short: true });

/** The class of a tile drawn at this size. A folded rect keeps its last size, so its class. */
export function tileSizeClass(size: { width: number; height: number }): TileSizeClass {
  const xs = size.width < TILE_XS_BELOW_PX;
  const short = size.height < TILE_SHORT_BELOW_PX;
  return xs ? (short ? XS_SHORT : XS) : short ? SHORT : FULL_SIZE;
}

/** The narrowest a tab is drawn in a bar: its icon, a few letters of its name and its ✕. */
export const TAB_MIN_PX = 96;
/** What a bar keeps for its own buttons: + New tab, +N, the controls, ⋯ and ✕. */
export const TAB_BAR_RESERVE_PX = 110;

/** What a tile's tab bar has room for: names with their folders, the names of agent tabs not
 *  shown, and how many tabs. */
export interface TabBarFit {
  readonly folders: boolean;
  readonly agentNames: boolean;
  readonly fits: number;
}

export const FULL_BAR: TabBarFit = Object.freeze({
  folders: true,
  agentNames: true,
  fits: Infinity,
});

/** A bar `width` px wide: under 560 px an agent tab not shown wears its face and mark only,
 *  under 420 px names drop their folders, and the tabs past what fits fold into +N. One tab
 *  always shows. */
export function tabBarFit(width: number): TabBarFit {
  return {
    folders: width >= TAB_FOLDERS_BELOW_PX,
    agentNames: width >= AGENT_BAR_OVERFLOW_BELOW_PX,
    fits: Math.max(1, Math.floor((width - TAB_BAR_RESERVE_PX) / TAB_MIN_PX)),
  };
}
