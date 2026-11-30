// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { focusOfTeam, RECENT_KEPT, useTileFocus } from "./tile-focus";

const focus = (team: string) => focusOfTeam(useTileFocus.getState().byTeam, team);

beforeEach(() => useTileFocus.setState({ byTeam: {} }));

describe("tile focus", () => {
  it("knows no focused tile for a team that never focused one", () => {
    expect(focus("t")).toEqual({ focused: null, last: null, recent: [] });
  });

  it("keeps the tile focused before as the last one", () => {
    useTileFocus.getState().focusTile("t", "a");
    useTileFocus.getState().focusTile("t", "b");
    expect(focus("t")).toEqual({ focused: "b", last: "a", recent: ["b", "a"] });
  });

  it("keeps the last tile when focus leaves the tiles, and each team its own", () => {
    useTileFocus.getState().focusTile("t", "a");
    useTileFocus.getState().focusTile("u", "x");
    useTileFocus.getState().blurTiles("t");
    expect(focus("t")).toEqual({ focused: null, last: "a", recent: ["a"] });
    useTileFocus.getState().focusTile("t", "b");
    expect(focus("t")).toEqual({ focused: "b", last: "a", recent: ["b", "a"] });
    expect(focus("u")).toEqual({ focused: "x", last: null, recent: ["x"] });
  });

  it("keeps the tiles focused, most recent first, each once, and only the last few", () => {
    for (const cell of ["a", "b", "a", "c"]) useTileFocus.getState().focusTile("t", cell);
    expect(focus("t").recent).toEqual(["c", "a", "b"]);
    for (let i = 0; i < RECENT_KEPT + 2; i++) useTileFocus.getState().focusTile("t", `x${i}`);
    expect(focus("t").recent).toHaveLength(RECENT_KEPT);
    expect(focus("t").recent[0]).toBe(`x${RECENT_KEPT + 1}`);
  });

  it("changes nothing when the focused tile is focused again", () => {
    useTileFocus.getState().focusTile("t", "a");
    const before = useTileFocus.getState().byTeam;
    useTileFocus.getState().focusTile("t", "a");
    expect(useTileFocus.getState().byTeam).toBe(before);
  });
});
