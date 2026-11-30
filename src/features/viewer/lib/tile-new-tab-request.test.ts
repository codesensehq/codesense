// SPDX-License-Identifier: MIT
/**
 * ⌥⇧⌘N with tiles on asks the focused tile's bar to open its + New tab menu, through a request
 * the bar takes once. With the flag off, or focus on a workspace's own terminals, nothing is asked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const tile = vi.hoisted(() => ({
  on: true,
  focused: "doc:acme:default/board.html" as string | null,
}));
vi.mock("./tile-key-actions", () => ({
  tileKeysOn: () => tile.on,
  focusedTabTileOf: () => tile.focused,
}));

import {
  openFocusedTileNewTab,
  requestNewTabMenu,
  takeNewTabMenuRequest,
  useTileNewTabRequest,
} from "./tile-new-tab-request";

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const request = () => useTileNewTabRequest.getState().request;

beforeEach(() => {
  tile.on = true;
  tile.focused = BOARD;
  useTileNewTabRequest.setState({ request: null });
});

describe("a + New tab menu request", () => {
  it("names the team and the tile, and is taken once by that tile only", () => {
    requestNewTabMenu(TEAM, BOARD);
    expect(request()).toMatchObject({ teamKey: TEAM, cell: BOARD });
    expect(takeNewTabMenuRequest("other:team", BOARD)).toBe(false);
    expect(takeNewTabMenuRequest(TEAM, "w1")).toBe(false);
    expect(takeNewTabMenuRequest(TEAM, BOARD)).toBe(true);
    expect(request()).toBeNull();
    expect(takeNewTabMenuRequest(TEAM, BOARD)).toBe(false);
  });

  it("a repeat request on the same tile is a new request", () => {
    requestNewTabMenu(TEAM, BOARD);
    const first = request();
    requestNewTabMenu(TEAM, BOARD);
    expect(request()).not.toBe(first);
    expect(request()!.nonce).toBeGreaterThan(first!.nonce);
  });

  it("is dropped when no bar takes it by the next task, so it never opens a menu later", async () => {
    requestNewTabMenu(TEAM, BOARD);
    await new Promise((r) => setTimeout(r, 0));
    expect(request()).toBeNull();
    expect(takeNewTabMenuRequest(TEAM, BOARD)).toBe(false);
  });

  it("⌥⇧⌘N asks the focused tile's bar", () => {
    expect(openFocusedTileNewTab(TEAM)).toBe(true);
    expect(request()).toMatchObject({ teamKey: TEAM, cell: BOARD });
  });

  it("⌥⇧⌘N asks nothing with a workspace focused, or with the flag off", () => {
    tile.focused = null;
    expect(openFocusedTileNewTab(TEAM)).toBe(false);
    tile.focused = BOARD;
    tile.on = false;
    expect(openFocusedTileNewTab(TEAM)).toBe(false);
    expect(request()).toBeNull();
  });
});
