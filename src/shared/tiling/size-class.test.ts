// SPDX-License-Identifier: MIT
/**
 * The one size table: a tile from 0 to under 320 px wide is `xs`, under 360 px tall is `short`,
 * and the floor and the agent-bar widths sit beside them, so every reader shares one set.
 */
import { describe, expect, it } from "vitest";

import {
  AGENT_BAR_FOLD_BELOW_PX,
  AGENT_BAR_OVERFLOW_BELOW_PX,
  FULL_BAR,
  FULL_SIZE,
  tabBarFit,
  TAB_FOLDERS_BELOW_PX,
  TILE_FLOOR_PX,
  TILE_RAIL_PX,
  TILE_SHORT_BELOW_PX,
  TILE_XS_BELOW_PX,
  tileSizeClass,
} from "./size-class";
import type { TileRect } from "./tile-host";

const tall = 800;
const wide = 1000;

describe("tileSizeClass", () => {
  it.each([0, 249, 250, 319])("%i px wide is xs", (width) => {
    expect(tileSizeClass({ width, height: tall })).toEqual({ xs: true, short: false });
  });

  it("320 px wide is full", () => {
    expect(tileSizeClass({ width: 320, height: tall })).toBe(FULL_SIZE);
  });

  it("359 px tall is short, 360 px is not", () => {
    expect(tileSizeClass({ width: wide, height: 359 })).toEqual({ xs: false, short: true });
    expect(tileSizeClass({ width: wide, height: 360 })).toBe(FULL_SIZE);
  });

  it("narrow and short at once is both", () => {
    expect(tileSizeClass({ width: 300, height: 340 })).toEqual({ xs: true, short: true });
  });

  it("one class is one object, so a reader compares by identity", () => {
    expect(tileSizeClass({ width: 260, height: 400 })).toBe(
      tileSizeClass({ width: 310, height: 900 }),
    );
    expect(FULL_SIZE).toEqual({ xs: false, short: false });
  });

  it("a folded rect keeps its class: the host keeps its last width and height", () => {
    const rect: TileRect = { x: 0, y: 0, width: 300, height: 340, foot: 0, folded: false };
    const folded: TileRect = { ...rect, folded: true };
    expect(tileSizeClass(folded)).toBe(tileSizeClass(rect));
  });
});

describe("the table", () => {
  it("holds the floor, the rail and the agent-bar widths", () => {
    expect(TILE_XS_BELOW_PX).toBe(320);
    expect(TILE_SHORT_BELOW_PX).toBe(360);
    expect(TILE_FLOOR_PX).toBe(250);
    expect(TILE_RAIL_PX).toBe(30);
    expect(TAB_FOLDERS_BELOW_PX).toBe(420);
    expect(AGENT_BAR_FOLD_BELOW_PX).toBe(480);
    expect(AGENT_BAR_OVERFLOW_BELOW_PX).toBe(560);
  });
});

describe("tabBarFit", () => {
  it.each([
    [250, false, false, 1],
    [280, false, false, 1],
    [300, false, false, 1],
    [419, false, false, 3],
    [420, true, false, 3],
    [559, true, false, 4],
    [560, true, true, 4],
  ])("a %i px bar: folders %s, agent names %s, %i tab(s)", (width, folders, agentNames, fits) => {
    expect(tabBarFit(width)).toEqual({ folders, agentNames, fits });
  });

  it("outside a tile a bar has room for everything", () => {
    expect(FULL_BAR).toEqual({ folders: true, agentNames: true, fits: Infinity });
  });
});
