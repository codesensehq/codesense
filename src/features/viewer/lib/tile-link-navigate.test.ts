// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({ openFileInTiles: vi.fn((..._: unknown[]) => false) }));
vi.mock("./tile-key-actions", () => ({ openFileInTiles: tiles.openFileInTiles }));

import { tileLinkNavigate } from "./tile-link-navigate";

const path = "/orgs/acme/core/content/plan.md";

beforeEach(() => {
  tiles.openFileInTiles.mockReset().mockReturnValue(false);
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
