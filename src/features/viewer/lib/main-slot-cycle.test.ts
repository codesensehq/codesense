// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { focusTileCell, focusedTileOf, focusScratchNoteEditor } = vi.hoisted(() => ({
  focusTileCell: vi.fn(),
  focusedTileOf: vi.fn<(scope: string) => string | null>(),
  focusScratchNoteEditor: vi.fn(),
}));
vi.mock("./tile-key-actions", () => ({ focusTileCell, focusedTileOf }));
vi.mock("./focus-cascade", () => ({ focusScratchNoteEditor }));

import { registerSlotArea } from "@/features/shell/slots/slot-areas";

import { cycleMainSlotPanes } from "./main-slot-cycle";

const TEAM = "acme/widgets:default";

let unregister: (() => void)[] = [];

beforeEach(() => {
  unregister = [
    registerSlotArea({ id: "main", primary: true }),
    registerSlotArea({ id: "bottom", primary: false }),
  ];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 0;
  });
  document.body.innerHTML =
    '<nav><button id="nav"></button></nav>' +
    '<section data-tile-area="main"><div data-tile-frame="ws-1"><textarea id="tile"></textarea></div></section>' +
    '<section data-tile-area="bottom"><textarea id="bottom"></textarea></section>';
  focusedTileOf.mockReturnValue("ws-1");
});

afterEach(() => {
  for (const off of unregister) off();
  vi.restoreAllMocks();
  focusTileCell.mockReset();
  focusScratchNoteEditor.mockReset();
  document.body.innerHTML = "";
});

const focus = (id: string) => document.getElementById(id)!.focus();

describe("cycleMainSlotPanes", () => {
  it("from outside main's tiles, focuses main's focused tile", () => {
    focus("nav");
    expect(cycleMainSlotPanes(TEAM, false)).toBe(true);
    expect(focusedTileOf).toHaveBeenCalledWith(TEAM);
    expect(focusTileCell).toHaveBeenCalledWith(TEAM, "ws-1");
  });

  it("from main's tiles, moves to the open scratch note", () => {
    focus("tile");
    expect(cycleMainSlotPanes(TEAM, true)).toBe(true);
    expect(focusScratchNoteEditor).toHaveBeenCalledTimes(1);
    expect(focusTileCell).not.toHaveBeenCalled();
  });

  it("from main's tiles with no scratch note, stays", () => {
    focus("tile");
    expect(cycleMainSlotPanes(TEAM, false)).toBe(false);
    expect(focusScratchNoteEditor).not.toHaveBeenCalled();
    expect(focusTileCell).not.toHaveBeenCalled();
  });

  it("from another area's tiles, lands in main's", () => {
    focus("bottom");
    expect(cycleMainSlotPanes(TEAM, true)).toBe(true);
    expect(focusTileCell).toHaveBeenCalledWith(TEAM, "ws-1");
  });

  it("does nothing with no tile in main", () => {
    focusedTileOf.mockReturnValue(null);
    focus("nav");
    expect(cycleMainSlotPanes(TEAM, true)).toBe(false);
    expect(focusTileCell).not.toHaveBeenCalled();
  });

  it("main's tiles are the primary area's, whatever its id", () => {
    for (const off of unregister) off();
    unregister = [
      registerSlotArea({ id: "main", primary: false }),
      registerSlotArea({ id: "bottom", primary: true }),
    ];
    focus("bottom");
    expect(cycleMainSlotPanes(TEAM, true)).toBe(true);
    expect(focusScratchNoteEditor).toHaveBeenCalledTimes(1);
  });
});
