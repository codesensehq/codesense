// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({
  focused: null as string | null,
  open: vi.fn(async (_team: string, _target: unknown) => true),
}));
vi.mock("./tile-key-actions", () => ({ focusedTabTileOf: () => tiles.focused }));
vi.mock("./tile-new-shell", () => ({ openNewShellInTile: tiles.open }));

import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import { newShellInFocusedAgentTile } from "./agent-tile-shell";

const TEAM = "acme:default";
const DEV = "agent:acme:default/dev";
const FAR = "agent:acme:default/far-builder";

beforeEach(() => {
  tiles.focused = null;
  tiles.open.mockClear();
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs.getState().update(
    TEAM,
    () =>
      new Map([
        ["c1", { keys: [DEV, "term-1"], active: DEV }],
        ["c2", { keys: ["term-2"], active: "term-2" }],
        ["c3", { keys: [FAR], active: FAR }],
      ]),
  );
});

describe("⌘T over a focused agent tile", () => {
  it("opens a new shell tab in that tile, and says so to its caller", () => {
    tiles.focused = "c1";
    expect(newShellInFocusedAgentTile(TEAM)).toBe(true);
    expect(tiles.open).toHaveBeenCalledExactlyOnceWith(TEAM, { cell: "c1" });
  });

  it("opens it on this Mac in a remote or offline agent's tile too: the tile is the target", () => {
    tiles.focused = "c3";
    expect(newShellInFocusedAgentTile(TEAM)).toBe(true);
    expect(tiles.open).toHaveBeenCalledExactlyOnceWith(TEAM, { cell: "c3" });
  });

  it("leaves ⌘T to today's new terminal tab over a shell tile, with no tile focused, or flag off", () => {
    tiles.focused = "c2";
    expect(newShellInFocusedAgentTile(TEAM)).toBe(false);
    // With the flag off no tile is ever focused for the keys.
    tiles.focused = null;
    expect(newShellInFocusedAgentTile(TEAM)).toBe(false);
    expect(newShellInFocusedAgentTile("")).toBe(false);
    expect(tiles.open).not.toHaveBeenCalled();
  });

  it("over an agent tile showing its shell tab, ⌘T is today's", () => {
    useTileCellTabs
      .getState()
      .update(TEAM, (c) => new Map(c).set("c1", { keys: [DEV, "term-1"], active: "term-1" }));
    tiles.focused = "c1";
    expect(newShellInFocusedAgentTile(TEAM)).toBe(false);
  });
});
