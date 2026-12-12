// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { buildTree } from "./test-fixtures/derived-tree";
import { filesTreeOf, withContextRoot } from "./context-root";

describe("withContextRoot", () => {
  it("puts the team's context at the top of the workspace's folder, as one named folder", () => {
    const folder = buildTree("invoice-app", {
      absoluteDirPath: "/ctx/invoice-app",
      subEpics: [buildTree("research", { absoluteDirPath: "/ctx/invoice-app/research" })],
    });
    const context = buildTree("", { absoluteDirPath: "/ctx" });
    const tree = withContextRoot(folder, context, "Context: core");
    expect(tree.absoluteDirPath).toBe("/ctx/invoice-app");
    expect(tree.subEpics.map((s) => [s.dirName, s.absoluteDirPath])).toEqual([
      ["Context: core", "/ctx"],
      ["research", "/ctx/invoice-app/research"],
    ]);
  });
});

describe("filesTreeOf", () => {
  const context = buildTree("", { absoluteDirPath: "/ctx" });
  const at = (path: string) => buildTree("x", { absoluteDirPath: path });
  const names = (path: string, filesRoot: string) =>
    filesTreeOf(at(path), context, filesRoot, "/ctx", "Context: core").subEpics.map(
      (s) => s.dirName,
    );

  it("adds the context only at the top of a workspace's own folder", () => {
    expect(names("/ctx/invoice-app", "/ctx/invoice-app")).toEqual(["Context: core"]);
    expect(names("/ctx/invoice-app/research", "/ctx/invoice-app")).toEqual([]);
  });

  it("adds nothing when Files already shows the team's root", () => {
    expect(names("/ctx", "/ctx")).toEqual([]);
  });
});
