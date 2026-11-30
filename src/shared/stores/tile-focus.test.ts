// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { focusOfTeam, useTileFocus } from "./tile-focus";

const focus = (team: string) => focusOfTeam(useTileFocus.getState().byTeam, team);

beforeEach(() => useTileFocus.setState({ byTeam: {} }));

describe("tile focus", () => {
  it("knows no focused tile for a team that never focused one", () => {
    expect(focus("t")).toEqual({ focused: null, last: null });
  });

  it("keeps the tile focused before as the last one", () => {
    useTileFocus.getState().focusTile("t", "a");
    useTileFocus.getState().focusTile("t", "b");
    expect(focus("t")).toEqual({ focused: "b", last: "a" });
  });

  it("keeps the last tile when focus leaves the tiles, and each team its own", () => {
    useTileFocus.getState().focusTile("t", "a");
    useTileFocus.getState().focusTile("u", "x");
    useTileFocus.getState().blurTiles("t");
    expect(focus("t")).toEqual({ focused: null, last: "a" });
    useTileFocus.getState().focusTile("t", "b");
    expect(focus("t")).toEqual({ focused: "b", last: "a" });
    expect(focus("u")).toEqual({ focused: "x", last: null });
  });

  it("changes nothing when the focused tile is focused again", () => {
    useTileFocus.getState().focusTile("t", "a");
    const before = useTileFocus.getState().byTeam;
    useTileFocus.getState().focusTile("t", "a");
    expect(useTileFocus.getState().byTeam).toBe(before);
  });
});
