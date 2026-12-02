// SPDX-License-Identifier: MIT
/**
 * The size rule has one table (`size-class.ts`). Tile code that writes its own 320, 360 or 250
 * forks the thresholds every tile, the agent tiles and the overlay share, so this guard fails on
 * a second copy. The tab grid's 220 px cell floor (`MIN_CELL_WIDTH_PX`) is a cell's, not a
 * tile's, and stays out.
 */
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(__dirname, "../..");
const TABLE = "shared/tiling/size-class.ts";

const isTest = (file: string) => /\.(test|spec)\.tsx?$|\.test-util\.tsx?$/.test(file);

const kitFiles = readdirSync(resolve(src, "shared/tiling"))
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => `shared/tiling/${name}`)
  .filter((file) => !isTest(file) && file !== TABLE);

/** The tile bodies and bars that read the size class, and the overlay that shares the table. */
const TILE_FEATURE_FILES = [
  "features/inbox/lib/overlay-layout.ts",
  "features/viewer/components/tile-tab-bar.tsx",
  "features/viewer/components/tile-tab-frame.tsx",
  "features/shell/components/tile-host-mount.tsx",
  "features/shell/components/tile-body-kinds.tsx",
  "features/shell/slots/dashboard-tile-body.tsx",
  "features/dashboard/components/story-aware-markdown.tsx",
  "features/viewer/components/source-diff-overlay.tsx",
  "features/viewer/components/scratch-note-panel.tsx",
  "features/viewer/components/story-tile-body.tsx",
  "features/viewer/components/diff-tile-body.tsx",
  "features/viewer/components/workspace-terminal-panels.tsx",
  "features/shell/components/cell-tab-parts.tsx",
  "features/viewer/lib/tile-arrangement.ts",
];

/** The files that draw the dedicated pane (the right bar) and read its floor and fold. */
const PANE_FILES = [
  "features/shell/components/pinned-edge.tsx",
  "features/shell/lib/pinned-edge-store.ts",
];

/** A bare 220 or 500, or one in px: the pane's floor and fold, which live in the table. */
const PANE_THRESHOLD = /(?<![\w.])(?:220|500)(?:px)?(?![\w.])/;

/** The source with its comments blanked, so a number in prose is not a threshold. */
function code(file: string): string {
  return readFileSync(resolve(src, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** A bare 250, 320 or 360, or one in px (`w-[320px]`); not part of a longer number or name. */
const THRESHOLD = /(?<![\w.])(?:250|320|360)(?:px)?(?![\w.])/;

describe("size table guard", () => {
  it("has the table and tile code to guard", () => {
    expect(readFileSync(resolve(src, TABLE), "utf8")).toMatch(/\b320\b/);
    expect(kitFiles.length).toBeGreaterThan(5);
  });

  it.each(["w-[320px]", "width: 250px", "max(360, w)", "minWidth: 320"])("catches %s", (text) => {
    expect(THRESHOLD.test(text)).toBe(true);
  });

  it.each(["1320", "320.5", "w320", "3200px", "TILE_XS_BELOW_PX"])("leaves %s", (text) => {
    expect(THRESHOLD.test(text)).toBe(false);
  });

  it.each([...kitFiles, ...TILE_FEATURE_FILES])("%s has no second 320, 360 or 250", (file) => {
    const hits = code(file)
      .split("\n")
      .map((line, i) => ({ line: i + 1, text: line.trim() }))
      .filter(({ text }) => THRESHOLD.test(text));
    expect(hits, `${relative(src, resolve(src, file))} reads the size table instead`).toEqual([]);
  });

  it.each([...kitFiles, ...PANE_FILES])("%s has no second 220 or 500", (file) => {
    const hits = code(file)
      .split("\n")
      .map((line, i) => ({ line: i + 1, text: line.trim() }))
      .filter(({ text }) => PANE_THRESHOLD.test(text));
    expect(hits, `${relative(src, resolve(src, file))} reads the size table instead`).toEqual([]);
  });
});
