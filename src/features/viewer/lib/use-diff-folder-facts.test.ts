// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { branchOfGraph } from "./use-diff-folder-facts";

const at = (...refs: [string, string][]) => ({
  refs: refs.map(([name, kind]) => ({ name, kind })),
});

describe("branchOfGraph", () => {
  it("is the local branch on the HEAD commit, though newer commits come first", () => {
    expect(
      branchOfGraph([
        at(["other", "local"]),
        at(["HEAD", "head"], ["feat/x", "local"], ["origin/x", "remote"]),
      ]),
    ).toBe("feat/x");
  });

  it("says detached when HEAD's commit has no local branch", () => {
    expect(branchOfGraph([at(["HEAD", "head"], ["v1", "tag"])])).toBe("detached");
  });

  it("knows nothing when the graph has no HEAD", () => {
    expect(branchOfGraph([])).toBeNull();
    expect(branchOfGraph([at(["main", "local"])])).toBeNull();
  });
});
