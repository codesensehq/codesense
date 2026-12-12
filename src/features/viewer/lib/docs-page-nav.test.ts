// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({
  openFileInTiles: vi.fn((..._: unknown[]) => true),
  isKeyInTiles: vi.fn((..._: unknown[]) => false),
}));
vi.mock("./tile-key-actions", () => ({
  openFileInTiles: tiles.openFileInTiles,
  isKeyInTiles: tiles.isKeyInTiles,
  fileTileKeyOf: (team: string, path: string) => `doc:${team}${path}`,
}));

import { useOrgStore } from "@/shared/stores/org-store";

import { replaceDocsPage, stepDocsPage } from "./docs-page-nav";
import { pageHistoryState, pushPageHistory, resetPageHistoryForTests } from "./tile-page-history";

const DOCS = "codesense/docs:getting-started";
const A = "/docs/getting-started/content/a.html";
const B = "/docs/getting-started/content/b.html";
const key = (path: string) => `doc:${DOCS}${path}`;

beforeEach(() => {
  tiles.openFileInTiles.mockReset().mockReturnValue(true);
  tiles.isKeyInTiles.mockReset().mockReturnValue(false);
  resetPageHistoryForTests();
  useOrgStore.setState({ orgs: [{ slug: "codesense/docs", org_root: "/docs" }] as never });
});

describe("stepping a docs tab through its pages", () => {
  it("opens the page before in place of this one", () => {
    pushPageHistory(key(B), A, B);
    expect(stepDocsPage("acme:core", DOCS, B, -1)).toBe(true);
    expect(tiles.openFileInTiles).toHaveBeenCalledWith("acme:core", A, undefined, {
      keyTeam: DOCS,
      replace: key(B),
    });
  });

  it("does nothing at either end of the history", () => {
    expect(stepDocsPage("acme:core", DOCS, A, -1)).toBe(false);
    expect(stepDocsPage("acme:core", DOCS, A, 1)).toBe(false);
    expect(tiles.openFileInTiles).not.toHaveBeenCalled();
  });

  it("stays where it was when the tab could not be replaced", () => {
    pushPageHistory(key(B), A, B);
    tiles.openFileInTiles.mockReturnValue(false);
    expect(stepDocsPage("acme:core", DOCS, B, -1)).toBe(false);
    expect(pageHistoryState(key(B))).toEqual({ canBack: true, canForward: false });
  });

  it("is not a docs page's step for a page of any other team", () => {
    expect(replaceDocsPage("acme:core", "acme:core", A, B)).toBe(false);
    expect(tiles.openFileInTiles).not.toHaveBeenCalled();
  });
});
