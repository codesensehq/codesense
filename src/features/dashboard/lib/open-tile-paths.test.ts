// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { NO_OPEN_TILES, openTilePaths } from "./open-tile-paths";

const cells = (...keys: string[]) => new Map([["cell", { keys, active: keys[0] }]]);

describe("openTilePaths", () => {
  it("lists the team's open files and every folder above them, up to the content root", () => {
    const open = openTilePaths(
      cells("doc:acme:core/research/interviews/a.md", "doc:acme:core/b.md"),
      "acme",
      "core",
      "/ctx/core",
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

  it("leaves out another team's files and tabs that aren't files", () => {
    const open = openTilePaths(
      cells("doc:acme:ops/x.md", "doc:other:core/y.md", "notes:scratch"),
      "acme",
      "core",
      "/ctx/core",
    );
    expect(open).toBe(NO_OPEN_TILES);
  });

  it("reads nothing with no content root", () => {
    expect(openTilePaths(cells("doc:acme:core/a.md"), "acme", "core", "")).toBe(NO_OPEN_TILES);
  });
});
