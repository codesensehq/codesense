// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { NO_OPEN_TILES, openTilePaths } from "./open-tile-paths";

const cells = (...keys: string[]) => new Map([["cell", { keys, active: keys[0] }]]);
/** A tab's file: `f:<path>` names one, anything else none. */
const fileOf = (key: string) => (key.startsWith("f:") ? key.slice(2) : null);

describe("openTilePaths", () => {
  it("lists the open files under the root and every folder above them, up to the root", () => {
    const open = openTilePaths(
      cells("f:/ctx/core/research/interviews/a.md", "f:/ctx/core/b.md"),
      "/ctx/core",
      fileOf,
    );
    expect([...open.files].sort()).toEqual([
      "/ctx/core/b.md",
      "/ctx/core/research/interviews/a.md",
    ]);
    expect([...open.folders].sort()).toEqual([
      "/ctx/core/research",
      "/ctx/core/research/interviews",
    ]);
  });

  it("leaves out files outside the root and tabs that show no file", () => {
    expect(openTilePaths(cells("f:/ctx/ops/x.md", "notes:scratch"), "/ctx/core", fileOf)).toBe(
      NO_OPEN_TILES,
    );
  });

  it("reads nothing with no root", () => {
    expect(openTilePaths(cells("f:/ctx/core/a.md"), "", fileOf)).toBe(NO_OPEN_TILES);
  });
});
