// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { changesByWorkspace, workspaceFolderOf, workspaceRepoOf } from "./workspace-folder";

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

describe("workspaceFolderOf", () => {
  it("is the workspace's own folder inside the team's content", () => {
    expect(workspaceFolderOf("/ctx/core/invoice-app", "/ctx/core")).toBe("/ctx/core/invoice-app");
  });

  it("is the content root for a folder outside it, or none", () => {
    expect(workspaceFolderOf("/code/site", "/ctx/core")).toBe("/ctx/core");
    expect(workspaceFolderOf(undefined, "/ctx/core")).toBe("/ctx/core");
  });
});

describe("changesByWorkspace", () => {
  const changed = ["/ctx/core/invoice-app/a.md", "/ctx/core/invoice-app/r/b.md", "/ctx/core/c.md"];

  it("counts the changed files in each workspace's own folder", () => {
    const counts = changesByWorkspace(
      new Map([
        ["invoice", "/ctx/core/invoice-app"],
        ["hiring", "/ctx/core/hiring"],
      ]),
      "/ctx/core",
      changed,
    );
    expect([...counts]).toEqual([["invoice", 2]]);
  });

  it("counts nothing for a workspace with no folder of its own", () => {
    const counts = changesByWorkspace(
      new Map<string, string | undefined>([
        ["home", undefined],
        ["site", "/code/site"],
      ]),
      "/ctx/core",
      changed,
    );
    expect(counts.size).toBe(0);
  });
});

describe("changesByWorkspace with nested folders", () => {
  it("counts a changed file once, for the deepest workspace folder holding it", () => {
    const counts = changesByWorkspace(
      new Map([
        ["app", "/ctx/core/app"],
        ["backend", "/ctx/core/app/backend"],
      ]),
      "/ctx/core",
      ["/ctx/core/app/backend/api.md", "/ctx/core/app/README.md"],
    );
    expect(Object.fromEntries(counts)).toEqual({ app: 1, backend: 1 });
  });
});
