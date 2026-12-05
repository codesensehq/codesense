// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";

import { navPathOfTileKey } from "./nav-path-of-tile-key";
import { useTeamSurfaceStore } from "./team-surface-store";

const TEAM = "acme:core";

beforeEach(() => {
  useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
  useTeamSurfaceStore.setState({ trees: {} });
});

describe("the nav path of a tile key", () => {
  it("is a file tile's file in its team's content", () => {
    expect(navPathOfTileKey("doc:acme:core/notes/plan.md", TEAM)).toBe(
      "/orgs/acme/core/content/notes/plan.md",
    );
  });

  it("is an outside file's own path", () => {
    expect(navPathOfTileKey("docpath:acme:core//src/app/main.ts", TEAM)).toBe("/src/app/main.ts");
  });

  it("is a story page's story file, read from the team's tree", () => {
    useTeamSurfaceStore.setState({
      trees: {
        [TEAM]: {
          dirPath: "",
          dirName: "",
          absoluteDirPath: "/orgs/acme/core/content",
          stories: [
            {
              storyId: "ACME-1",
              fileName: "ACME-1.md",
              filePath: "/orgs/acme/core/content/ACME-1.md",
            },
          ],
          docs: [],
          subEpics: [],
        },
      } as never,
    });
    expect(navPathOfTileKey("story-page:ACME-1", TEAM)).toBe("/orgs/acme/core/content/ACME-1.md");
    expect(navPathOfTileKey("story-page:ACME-9", TEAM)).toBeNull();
  });

  it("is null for a tab that is no file", () => {
    for (const key of [
      "agent:acme:core/dev",
      "term-1",
      "notes:scratch",
      "inbox:acme",
      "diff:context:abc",
      "page:virtual://settings",
    ])
      expect(navPathOfTileKey(key, TEAM)).toBeNull();
  });
});
