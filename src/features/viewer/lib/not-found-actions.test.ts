// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { TileLayout } from "@/shared/tiling/tile-keys";

const actions = vi.hoisted(() => ({
  layout: null as TileLayout | null,
  commitTileLayout: vi.fn(() => true),
  closeTabIn: vi.fn(async () => true),
  openKeyInTiles: vi.fn(() => true),
  undoTileLayout: vi.fn(() => true),
}));
vi.mock("./tile-key-actions", () => ({
  commitTileLayout: actions.commitTileLayout,
  closeTabIn: actions.closeTabIn,
  openKeyInTiles: actions.openKeyInTiles,
  undoTileLayout: actions.undoTileLayout,
  tileLayoutOf: () => actions.layout,
  tileNameOf: (_team: string, key: string) => key.split("/").pop(),
}));
vi.mock("@/shared/lib/team-key", () => ({ getActiveTeamKey: () => "acme:core" }));
const posted = vi.hoisted(() => vi.fn());
vi.mock("@/shared/stores/status-line-store", () => ({ postStatusLine: posted }));

import {
  cellHolding,
  matchKeyOf,
  openMatch,
  removeNotFound,
  replaceKey,
  showInGonePlace,
} from "./not-found-actions";

const GONE = "doc:acme:core/old/pipeline.html";
const MATCH = "doc:acme:core/dashboards/pipeline.html";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (...ids: string[]): MosaicNode =>
  ({
    kind: "split",
    axis: "row",
    children: ids.map(leaf),
    sizes: ids.map(() => 100 / ids.length),
  }) as MosaicNode;

beforeEach(() => {
  actions.layout = { tree: row(GONE, "agent:acme:core/dev"), cells: new Map() };
});
afterEach(() => vi.clearAllMocks());

describe("matchKeyOf", () => {
  it("names the match in the gone file's org and team", () => {
    expect(matchKeyOf(GONE, "dashboards/pipeline.html")).toBe(MATCH);
    expect(matchKeyOf("agent:acme:core/dev", "x.md")).toBeNull();
    expect(matchKeyOf(GONE, "../escape.md")).toBeNull();
  });
});

describe("replaceKey", () => {
  it("renames a one-tab tile, keeping its place", () => {
    const next = replaceKey(actions.layout!, GONE, GONE, MATCH)!;
    expect(cellHolding(next, MATCH)).toBe(MATCH);
    expect(cellHolding(next, GONE)).toBeNull();
    expect(next.cells.size).toBe(0);
  });

  it("puts the match in a tab's place, shown when the gone tab was", () => {
    const cells = new Map([
      ["agent:acme:core/dev", { keys: ["agent:acme:core/dev", GONE], active: GONE }],
    ]);
    const layout: TileLayout = { tree: row("agent:acme:core/dev"), cells };
    const next = replaceKey(layout, "agent:acme:core/dev", GONE, MATCH)!;
    expect(next.tree).toBe(layout.tree);
    expect(next.cells.get("agent:acme:core/dev")).toEqual({
      keys: ["agent:acme:core/dev", MATCH],
      active: MATCH,
    });
  });

  it("refuses a tile that doesn't hold the key", () => {
    expect(replaceKey(actions.layout!, "agent:acme:core/dev", GONE, MATCH)).toBeNull();
  });
});

describe("openMatch", () => {
  it("commits the match in place as one replace", () => {
    expect(openMatch(GONE, "dashboards/pipeline.html")).toBe(true);
    const [team, next, cause, gesture] = actions.commitTileLayout.mock.calls[0] as unknown[];
    expect(team).toBe("acme:core");
    expect(cellHolding(next as TileLayout, MATCH)).toBe(MATCH);
    expect(cause).toEqual({ gesture: "notFound.openMatch" });
    expect(gesture).toEqual({ op: "replace", from: GONE, to: MATCH });
  });

  it("shows a match already open where it is", () => {
    actions.layout = { tree: row(GONE, MATCH), cells: new Map() };
    openMatch(GONE, "dashboards/pipeline.html");
    expect(actions.openKeyInTiles).toHaveBeenCalledWith("acme:core", MATCH);
    expect(actions.commitTileLayout).not.toHaveBeenCalled();
  });
});

describe("showInGonePlace", () => {
  const GONE_DIFF = "diff:source:wt-a";
  const OTHER_DIFF = "diff:source:wt-b";

  it("puts another worktree's diff in a gone one's tab, as one undo step", () => {
    const cells = new Map([
      ["agent:acme:core/dev", { keys: ["agent:acme:core/dev", GONE_DIFF], active: GONE_DIFF }],
    ]);
    actions.layout = { tree: row("agent:acme:core/dev"), cells };
    expect(showInGonePlace("acme:core", GONE_DIFF, OTHER_DIFF)).toBe(true);
    const [team, next, cause, gesture] = actions.commitTileLayout.mock.calls[0] as unknown[];
    expect(team).toBe("acme:core");
    expect((next as TileLayout).cells.get("agent:acme:core/dev")).toEqual({
      keys: ["agent:acme:core/dev", OTHER_DIFF],
      active: OTHER_DIFF,
    });
    expect(cause).toEqual({ gesture: "notFound.openMatch" });
    expect(gesture).toBeUndefined();
  });

  it("changes nothing for the same key or a key the tiles don't hold", () => {
    expect(showInGonePlace("acme:core", GONE, GONE)).toBe(false);
    expect(showInGonePlace("acme:core", "diff:source:none", OTHER_DIFF)).toBe(false);
    expect(actions.commitTileLayout).not.toHaveBeenCalled();
  });
});

describe("removeNotFound", () => {
  it("closes the tab as ⌘W does and offers Undo on the status line", async () => {
    expect(await removeNotFound(GONE)).toBe(true);
    expect(actions.closeTabIn).toHaveBeenCalledWith("acme:core", GONE, GONE, {
      gesture: "notFound.remove",
    });
    const line = posted.mock.calls[0][0];
    expect(line).toMatchObject({ kind: "undo", text: "Removed pipeline.html" });
    line.action.run();
    expect(actions.undoTileLayout).toHaveBeenCalledWith("acme:core");
  });

  it("says nothing when the close is declined", async () => {
    actions.closeTabIn.mockResolvedValueOnce(false);
    expect(await removeNotFound(GONE)).toBe(false);
    expect(posted).not.toHaveBeenCalled();
  });

  it("does nothing for a ref the tiles don't hold", async () => {
    expect(await removeNotFound("doc:acme:core/elsewhere.md")).toBe(false);
    expect(actions.closeTabIn).not.toHaveBeenCalled();
    expect(posted).not.toHaveBeenCalled();
  });
});
