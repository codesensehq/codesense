// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { DerivedPipelineTree } from "@/shared/lib/pipeline-graph/types";

import { storyStatusById } from "./team-surface-store";

const tree = (stories: object[], subEpics: DerivedPipelineTree[] = []) =>
  ({ dirPath: "", dirName: "", absoluteDirPath: "/x", stories, subEpics }) as DerivedPipelineTree;

describe("storyStatusById", () => {
  it("finds a story's stage by its id, in a sub-epic too", () => {
    const t = tree(
      [{ storyId: "A-1", status: "review" }],
      [tree([{ storyId: "B-2", status: null }])],
    );
    expect(storyStatusById(t, "A-1")).toBe("review");
    expect(storyStatusById(t, "B-2")).toBeNull();
  });

  it("is undefined for a story the tree doesn't list", () => {
    expect(storyStatusById(tree([]), "C-3")).toBeUndefined();
  });
});
