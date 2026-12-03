// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";

import { useTileDocFile } from "./tile-doc-file";
import {
  resetTilePrivateOverridesForTests,
  setTilePrivateOverride,
  showTilePrivateVersion,
} from "./tile-private-override";

const KEY = "doc:acme:core/notes/plan.md";
const MINE = {
  path: "/h/users/42/scratch/orgs/acme/core/content/notes/plan.md",
  contentRoot: "/h/users/42/scratch/orgs/acme/core/content",
  shown: true,
};

beforeEach(() => {
  resetTilePrivateOverridesForTests();
  useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
});

describe("a file tile's file", () => {
  it("is the team's file in its team's content", () => {
    const { result } = renderHook(() => useTileDocFile(KEY));
    expect(result.current).toEqual({
      filePath: "/orgs/acme/core/content/notes/plan.md",
      teamContentPath: "/orgs/acme/core/content",
      teamKey: "acme:core",
      private: false,
    });
  });

  it("is the private file while the tile shows its private override, and the team's after", () => {
    const { result } = renderHook(() => useTileDocFile(KEY));
    act(() => setTilePrivateOverride(KEY, MINE));
    expect(result.current).toEqual({
      filePath: MINE.path,
      teamContentPath: MINE.contentRoot,
      teamKey: "acme:core",
      private: true,
    });
    act(() => showTilePrivateVersion(KEY, false));
    expect(result.current?.filePath).toBe("/orgs/acme/core/content/notes/plan.md");
    expect(result.current?.private).toBe(false);
  });

  it("is the absolute path of a file outside the team's content, its links from the content", () => {
    const { result } = renderHook(() => useTileDocFile("docpath:acme:core//repos/app/src/main.ts"));
    expect(result.current).toEqual({
      filePath: "/repos/app/src/main.ts",
      teamContentPath: "/orgs/acme/core/content",
      teamKey: "acme:core",
      private: false,
    });
  });

  it("is none for another kind of key", () => {
    expect(renderHook(() => useTileDocFile("term-1")).result.current).toBeNull();
  });
});
