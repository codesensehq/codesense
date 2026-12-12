// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({
  openFileInTiles: vi.fn((..._: unknown[]) => false),
  isKeyInTiles: vi.fn((..._: unknown[]) => false),
}));
vi.mock("./tile-key-actions", () => ({
  openFileInTiles: tiles.openFileInTiles,
  isKeyInTiles: tiles.isKeyInTiles,
  fileTileKeyOf: (team: string, path: string) => `doc:${team}${path}`,
}));

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { pageHistoryState, resetPageHistoryForTests } from "./tile-page-history";
import { tileLinkNavigate } from "./tile-link-navigate";

const path = "/orgs/acme/core/content/plan.md";

beforeEach(() => {
  tiles.openFileInTiles.mockReset().mockReturnValue(false);
  tiles.isKeyInTiles.mockReset().mockReturnValue(false);
  resetPageHistoryForTests();
  useOrgStore.setState({ orgs: [{ slug: "codesense/docs", org_root: "/docs" }] as never });
});

describe("a link in a doc whose host gave it no opener", () => {
  it("opens in the team's tiles as a preview", () => {
    tiles.openFileInTiles.mockReturnValue(true);
    tileLinkNavigate("acme:core")(path);
    expect(tiles.openFileInTiles).toHaveBeenCalledWith("acme:core", path, undefined, {
      preview: true,
    });
  });

  it("opens to keep when asked for a new tab", () => {
    tileLinkNavigate("acme:core")(path, { openInNewTab: true });
    expect(tiles.openFileInTiles).toHaveBeenCalledWith("acme:core", path, undefined, {
      preview: false,
    });
  });

  it("does nothing more with tiles off, as before", () => {
    expect(() => tileLinkNavigate("acme:core")(path)).not.toThrow();
    expect(tiles.openFileInTiles).toHaveBeenCalledTimes(1);
  });

  it("leaves a link to an anchor alone, as before", () => {
    tileLinkNavigate("acme:core")(path, { hash: "#goals" });
    expect(tiles.openFileInTiles).not.toHaveBeenCalled();
  });
});

describe("a link from one docs page to another", () => {
  const DOCS = "codesense/docs:getting-started";
  const from = { scope: "acme:core", filePath: "/docs/getting-started/content/a.html" };
  const to = "/docs/getting-started/content/b.html";
  const oldKey = `doc:${DOCS}${from.filePath}`;
  const newKey = `doc:${DOCS}${to}`;

  it("replaces the page in its own tab, keyed by the docs team, and pushes the history", () => {
    tiles.openFileInTiles.mockReturnValue(true);
    tileLinkNavigate(DOCS, from)(to);
    expect(tiles.openFileInTiles).toHaveBeenCalledWith("acme:core", to, undefined, {
      keyTeam: DOCS,
      replace: oldKey,
    });
    expect(pageHistoryState(newKey).canBack).toBe(true);
  });

  it("scrolls the new page to the link's anchor", () => {
    tiles.openFileInTiles.mockReturnValue(true);
    const request = vi.spyOn(useViewerStore.getState(), "requestFileHash");
    tileLinkNavigate(DOCS, from)(to, { hash: "#setup" });
    expect(tiles.openFileInTiles).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("acme:core", to, "#setup");
  });

  it("still opens a new tab for a modifier-click", () => {
    tileLinkNavigate(DOCS, from)(to, { openInNewTab: true });
    expect(tiles.openFileInTiles).toHaveBeenCalledWith(DOCS, to, undefined, {
      preview: false,
    });
  });

  it("keeps today's preview for a link out of the docs, and for a page of another team", () => {
    tileLinkNavigate(DOCS, from)("/orgs/acme/core/content/plan.md");
    expect(tiles.openFileInTiles).toHaveBeenLastCalledWith(
      DOCS,
      "/orgs/acme/core/content/plan.md",
      undefined,
      { preview: true },
    );
    tileLinkNavigate("acme:core", {
      scope: "acme:core",
      filePath: "/orgs/acme/core/content/x.html",
    })(to);
    expect(tiles.openFileInTiles).toHaveBeenLastCalledWith("acme:core", to, undefined, {
      preview: true,
    });
  });
});
