// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { workspaceRepoOf } from "./workspace-folder";

const repos = [
  { key: "northwind", root: "/ctx/northwind" },
  { key: "studio", root: "/ctx/studio" },
  { key: "inner", root: "/ctx/northwind/vendor/inner" },
];

describe("workspaceRepoOf", () => {
  it("is the repo whose root holds the workspace's folder", () => {
    expect(workspaceRepoOf("/ctx/studio/web/content", repos, "northwind")).toBe("studio");
    expect(workspaceRepoOf("/ctx/northwind", repos, "studio")).toBe("northwind");
  });

  it("takes the deepest root when roots nest", () => {
    expect(workspaceRepoOf("/ctx/northwind/vendor/inner/a", repos, "studio")).toBe("inner");
  });

  it("falls back for a folder in no repo, or no folder", () => {
    expect(workspaceRepoOf("/code/site", repos, "northwind")).toBe("northwind");
    expect(workspaceRepoOf(undefined, repos, "studio")).toBe("studio");
    expect(workspaceRepoOf("/ctx/northwind-old", repos, "studio")).toBe("studio");
  });
});
