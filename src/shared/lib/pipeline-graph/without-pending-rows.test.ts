// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { buildTree } from "./test-fixtures/derived-tree";
import type { DerivedPipelineTree } from "./types";
import { withoutPendingRows } from "./without-pending-rows";

const progress = { filesSeen: 4, filesPending: 2, dirsPending: 1, stopped: false };
const doc = (fileName: string, pending?: boolean) => ({
  fileName,
  filePath: `/ctx/pipe/${fileName}`,
  ...(pending ? { pending } : {}),
});
const mainDoc = (pending?: boolean) => ({
  filePath: "/ctx/pipe/epic/README.md",
  supportingDocs: null,
  purposeText: null,
  ...(pending ? { pending } : {}),
});

describe("withoutPendingRows", () => {
  it("drops a pending doc and keeps a read one", () => {
    const tree: DerivedPipelineTree = {
      ...buildTree(""),
      docs: [doc("read.md"), doc("unread.md", true)],
      progress,
    };
    expect(withoutPendingRows(tree).docs).toEqual([doc("read.md")]);
  });

  it("drops a pending main doc, at any depth", () => {
    const epic = { ...buildTree("epic"), mainDoc: mainDoc(true) };
    const tree: DerivedPipelineTree = { ...buildTree(""), mainDoc: mainDoc(), subEpics: [epic] };
    const stripped = withoutPendingRows(tree);
    expect(stripped.mainDoc).toEqual(mainDoc());
    expect(stripped.subEpics[0].mainDoc).toBeNull();
  });

  it("drops a pending dir and keeps the root's progress", () => {
    const unlisted = { ...buildTree("later"), pending: true };
    const nested = { ...buildTree("later"), pending: true };
    const epic = { ...buildTree("epic"), subEpics: [nested] };
    const tree: DerivedPipelineTree = { ...buildTree(""), subEpics: [epic, unlisted], progress };
    const stripped = withoutPendingRows(tree);
    expect(stripped.subEpics.map((dir) => dir.dirName)).toEqual(["epic"]);
    expect(stripped.subEpics[0].subEpics).toEqual([]);
    expect(stripped.progress).toBe(progress);
  });
});
