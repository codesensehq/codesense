// SPDX-License-Identifier: MIT
/**
 * The tab menu's moves from the command palette act on the acting tile's shown tab: Split Tab
 * Right and Down split it off, and Move Tab to… asks its bar for its menu, through a request the
 * bar takes once. With the flag off, or no tile with tabs of its own, nothing happens.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const tile = vi.hoisted(() => ({ acting: null as string | null }));
vi.mock("./tile-key-actions", () => ({
  actingTabTileOf: () => tile.acting,
  tileLayoutOf: () => ({
    tree: null,
    cells: new Map([[BOARD, { keys: [BOARD, NOTES], active: NOTES }]]),
  }),
}));
const moves = vi.hoisted(() => ({ split: vi.fn((..._: unknown[]) => true) }));
vi.mock("./tile-menu-moves", () => ({ splitTileTab: moves.split }));

import { openActingTileTabMenu, splitActingTileTab } from "./tile-tab-palette";
import {
  requestTileTabMenu,
  takeTileTabMenuRequest,
  useTileTabMenuRequest,
} from "./tile-tab-menu-request";

const TEAM = "acme:default";
const request = () => useTileTabMenuRequest.getState().request;

beforeEach(() => {
  tile.acting = BOARD;
  moves.split.mockClear();
  useTileTabMenuRequest.setState({ request: null });
});

describe("a tab menu request", () => {
  it("is taken once, by a bar that shows the tab", () => {
    requestTileTabMenu(NOTES);
    expect(takeTileTabMenuRequest(new Set([BOARD]))).toBeNull();
    expect(takeTileTabMenuRequest(new Set([BOARD, NOTES]))).toBe(NOTES);
    expect(request()).toBeNull();
    expect(takeTileTabMenuRequest(new Set([NOTES]))).toBeNull();
  });

  it("is dropped when no bar takes it by the next task, so it never opens a menu later", async () => {
    requestTileTabMenu(NOTES);
    await new Promise((r) => setTimeout(r, 0));
    expect(takeTileTabMenuRequest(new Set([NOTES]))).toBeNull();
  });
});

describe("the palette's tab moves", () => {
  it("split the acting tile's shown tab right or down", () => {
    expect(splitActingTileTab("right", TEAM)).toBe(true);
    expect(moves.split).toHaveBeenLastCalledWith(TEAM, BOARD, NOTES, "right");
    expect(splitActingTileTab("down", TEAM)).toBe(true);
    expect(moves.split).toHaveBeenLastCalledWith(TEAM, BOARD, NOTES, "down");
  });

  it("Move Tab to… asks for the shown tab's own menu", () => {
    expect(openActingTileTabMenu(TEAM)).toBe(true);
    expect(request()).toMatchObject({ key: NOTES });
  });

  it("do nothing with no tile to act on", () => {
    tile.acting = null;
    expect(splitActingTileTab("right", TEAM)).toBe(false);
    expect(openActingTileTabMenu(TEAM)).toBe(false);
    expect(moves.split).not.toHaveBeenCalled();
    expect(request()).toBeNull();
  });
});
