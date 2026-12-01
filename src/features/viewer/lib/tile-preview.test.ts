// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import type { CellTabsMap } from "@/shared/tiling/tile-tabs";
import { TABS_MAX, moveTab, tabsOf } from "@/shared/tiling/tile-tabs";

import { setTileFileEditing, resetTileFileEditForTests } from "./tile-file-edit";
import {
  isPreviewIn,
  pinTilePreview,
  placePreviewKey,
  resetTilePreviewsForTests,
  setTilePreview,
  tilePreviews,
} from "./tile-preview";

const A = "doc:acme:default/a.md";
const B = "doc:acme:default/b.md";
const C = "doc:acme:default/c.md";
const D = "doc:acme:default/d.md";

const cellsOf = (entries: [string, { keys: string[]; active: string }][]): CellTabsMap =>
  new Map(entries);

beforeEach(() => {
  resetTilePreviewsForTests();
  resetTileFileEditForTests();
});

describe("the preview rule", () => {
  // Each row: the cells before, the previews, the key opened, the cells to try (focused first),
  // and where it lands.
  const rows: {
    name: string;
    cells: CellTabsMap;
    previews: [string, string][];
    order: string[];
    lands: { cell: string; keys: string[]; replaced: string | null };
  }[] = [
    {
      name: "opens as a new tab of the focused cell when it holds no preview",
      cells: cellsOf([["x", { keys: ["x", A], active: "x" }]]),
      previews: [],
      order: ["x", "y"],
      lands: { cell: "x", keys: ["x", D, A], replaced: null },
    },
    {
      name: "replaces the focused cell's preview in its place",
      cells: cellsOf([["x", { keys: ["x", A, B], active: "x" }]]),
      previews: [[A, "x"]],
      order: ["x"],
      lands: { cell: "x", keys: ["x", D, B], replaced: A },
    },
    {
      name: "never replaces another cell's preview, even when the focused cell is full",
      cells: cellsOf([
        [
          "x",
          { keys: ["x", ...Array.from({ length: TABS_MAX - 1 }, (_, i) => `t${i}`)], active: "x" },
        ],
        ["y", { keys: ["y", C], active: "y" }],
      ]),
      previews: [[C, "y"]],
      order: ["x", "y"],
      lands: { cell: "y", keys: ["y", D, C], replaced: null },
    },
    {
      name: "reads a preview that left its cell as pinned, so it is not replaced",
      cells: cellsOf([
        ["x", { keys: ["x"], active: "x" }],
        ["y", { keys: ["y", A], active: "y" }],
      ]),
      previews: [[A, "x"]],
      order: ["y"],
      lands: { cell: "y", keys: ["y", D, A], replaced: null },
    },
  ];

  for (const row of rows) {
    it(row.name, () => {
      const placed = placePreviewKey(row.cells, new Map(row.previews), D, row.order);
      expect(placed && { cell: placed.cell, replaced: placed.replaced }).toEqual({
        cell: row.lands.cell,
        replaced: row.lands.replaced,
      });
      expect(tabsOf(placed!.cells, row.lands.cell)).toEqual({ keys: row.lands.keys, active: D });
    });
  }

  it("is null when no cell has room", () => {
    const full = { keys: Array.from({ length: TABS_MAX }, (_, i) => `t${i}`), active: "t0" };
    expect(placePreviewKey(cellsOf([["x", full]]), new Map(), D, ["x"])).toBeNull();
  });
});

describe("the preview flag", () => {
  it("holds one preview per cell: the one it replaced is forgotten", () => {
    setTilePreview(A, "x");
    setTilePreview(B, "x", A);
    expect([...tilePreviews()]).toEqual([[B, "x"]]);
  });

  it("is pinned once its tab moves to another cell, and not by a move along its own bar", () => {
    setTilePreview(A, "x");
    const cells = cellsOf([["x", { keys: ["x", A], active: A }]]);
    expect(isPreviewIn(cells, tilePreviews(), A)).toBe(true);
    expect(isPreviewIn(moveTab(cells, "x", A, 0), tilePreviews(), A)).toBe(true);
    const split = cellsOf([
      ["x", { keys: ["x"], active: "x" }],
      [A, { keys: [A], active: A }],
    ]);
    expect(isPreviewIn(split, tilePreviews(), A)).toBe(false);
  });

  it("is pinned by an edit, and by a pin, and pinning a tab that isn't one changes nothing", () => {
    setTilePreview(A, "x");
    setTilePreview(B, "y");
    setTileFileEditing(A, true);
    expect(tilePreviews().has(A)).toBe(false);
    pinTilePreview(B);
    expect(tilePreviews().size).toBe(0);
    const before = tilePreviews();
    pinTilePreview(C);
    expect(tilePreviews()).toBe(before);
  });
});
