// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  changesByWorkspace,
  folderToLink,
  ownFolderOf,
  workspaceFolderOf,
  workspaceRepoOf,
} from "./workspace-folder";

const repos = [
  { key: "northwind", root: "/ctx/northwind" },
  { key: "studio", root: "/ctx/studio" },
  { key: "inner", root: "/ctx/northwind/vendor/inner" },
];

describe("workspaceRepoOf", () => {
  it("is the repo whose root holds the workspace's folder", () => {
    expect(workspaceRepoOf({ cwd: "/ctx/studio/web/content" }, repos, "northwind")).toBe("studio");
    expect(workspaceRepoOf({ cwd: "/ctx/northwind" }, repos, "studio")).toBe("northwind");
  });

  it("reads the linked folder before the working folder", () => {
    const ws = { cwd: "/code/site", folder: "/ctx/studio/web/content/site" };
    expect(workspaceRepoOf(ws, repos, "northwind")).toBe("studio");
  });

  it("takes the deepest root when roots nest", () => {
    expect(workspaceRepoOf({ cwd: "/ctx/northwind/vendor/inner/a" }, repos, "studio")).toBe(
      "inner",
    );
  });

  it("falls back for a folder in no repo, or no folder", () => {
    expect(workspaceRepoOf({ cwd: "/code/site" }, repos, "northwind")).toBe("northwind");
    expect(workspaceRepoOf({}, repos, "studio")).toBe("studio");
    expect(workspaceRepoOf({ cwd: "/ctx/northwind-old" }, repos, "studio")).toBe("studio");
  });
});

describe("the folder a workspace owns", () => {
  const root = "/ctx/core";

  it("is its link, wherever it is", () => {
    expect(ownFolderOf({ cwd: "/code/site", folder: "/ctx/core/site" }, root)).toBe(
      "/ctx/core/site",
    );
    expect(workspaceFolderOf({ folder: "/elsewhere/notes" }, root)).toBe("/elsewhere/notes");
  });

  it("is none once unlinked on purpose, whatever its working folder", () => {
    expect(ownFolderOf({ cwd: "/ctx/core/invoice-app", folder: "" }, root)).toBeNull();
    expect(workspaceFolderOf({ cwd: "/ctx/core/invoice-app", folder: "" }, root)).toBe(root);
  });

  it("never linked, is its working folder inside the root, but never the root itself", () => {
    expect(workspaceFolderOf({ cwd: "/ctx/core/invoice-app" }, root)).toBe("/ctx/core/invoice-app");
    expect(ownFolderOf({ cwd: "/ctx/core" }, root)).toBeNull();
    expect(workspaceFolderOf({ cwd: "/code/site" }, root)).toBe(root);
    expect(workspaceFolderOf({}, root)).toBe(root);
  });
});

describe("folderToLink: linking a workspace saved before links", () => {
  const roots = ["/ctx/core", "/ctx/ops"];

  it("links the folder it already mirrors, inside a team's root", () => {
    expect(folderToLink({ cwd: "/ctx/ops/payments" }, roots)).toBe("/ctx/ops/payments");
  });

  it("links nothing for a team's root, a folder outside every root, or no folder", () => {
    expect(folderToLink({ cwd: "/ctx/core" }, roots)).toBeNull();
    expect(folderToLink({ cwd: "/code/site" }, roots)).toBeNull();
    expect(folderToLink({}, roots)).toBeNull();
  });

  it("never touches a workspace linked or unlinked already", () => {
    expect(folderToLink({ cwd: "/ctx/core/a", folder: "/ctx/core/b" }, roots)).toBeNull();
    expect(folderToLink({ cwd: "/ctx/core/a", folder: "" }, roots)).toBeNull();
  });
});

describe("changesByWorkspace", () => {
  const changed = ["/ctx/core/invoice-app/a.md", "/ctx/core/invoice-app/r/b.md", "/ctx/core/c.md"];

  it("counts the changed files in each workspace's own folder, its link first, the deepest once", () => {
    const counts = changesByWorkspace(
      new Map([
        ["invoice", { cwd: "/ctx/core/invoice-app" }],
        ["linked", { cwd: "/code/x", folder: "/ctx/core/invoice-app/r" }],
        ["hiring", { cwd: "/ctx/core/hiring" }],
      ]),
      "/ctx/core",
      changed,
    );
    expect([...counts]).toEqual([
      ["invoice", 1],
      ["linked", 1],
    ]);
  });

  it("counts nothing for a workspace with no folder of its own", () => {
    const counts = changesByWorkspace(
      new Map([
        ["home", {}],
        ["root", { cwd: "/ctx/core" }],
        ["site", { cwd: "/code/site" }],
        ["unlinked", { cwd: "/ctx/core/invoice-app", folder: "" }],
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
        ["app", { cwd: "/ctx/core/app" }],
        ["backend", { cwd: "/ctx/core/app/backend" }],
      ]),
      "/ctx/core",
      ["/ctx/core/app/backend/api.md", "/ctx/core/app/README.md"],
    );
    expect(Object.fromEntries(counts)).toEqual({ app: 1, backend: 1 });
  });
});
