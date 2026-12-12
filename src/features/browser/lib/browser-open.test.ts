// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({
  open: vi.fn(),
  close: vi.fn(),
  focus: vi.fn(),
  /** Which cell of the one tree holds each tab. */
  cellOf: {} as Record<string, string>,
}));

vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openKeyInTiles: tiles.open,
  closeKeyInTiles: tiles.close,
}));
vi.mock("@/features/viewer/lib/tile-terminals", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-terminals")>()),
  heldTileKeys: () => ({ byTeam: new Map() }),
}));
vi.mock("@/shared/stores/tile-cell-tabs", async (original) => ({
  ...(await original<typeof import("@/shared/stores/tile-cell-tabs")>()),
  cellHoldingTab: (_cells: unknown, key: string) => tiles.cellOf[key] ?? null,
}));

import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { routePopup } from "./browser-open";
import { unasked } from "@/shared/lib/unasked-focus";

const SCOPE = "acme:dev";
const OPENER = "browser:site";
const POPUP = "browser:signin";

beforeEach(() => {
  useTileCellTabs.setState({ byTeam: { [SCOPE]: {} } } as never);
  useTileFocus.setState({ focusTile: tiles.focus } as never);
  tiles.open.mockClear();
  tiles.close.mockClear();
  tiles.focus.mockClear();
  tiles.cellOf = { [OPENER]: "c1" };
});

it("opens a page's popup as a tab in its opener's group", () => {
  routePopup({ key: POPUP, opener: OPENER, closed: false });
  expect(tiles.focus).toHaveBeenCalledWith(SCOPE, "c1");
  expect(tiles.open).toHaveBeenCalledWith(SCOPE, POPUP);
  expect(tiles.close).not.toHaveBeenCalled();
});

it("closes a popup that closed itself and shows its opener again", () => {
  tiles.cellOf[POPUP] = "c1";
  routePopup({ key: POPUP, opener: OPENER, closed: true });
  expect(tiles.close).toHaveBeenCalledWith(SCOPE, POPUP);
  expect(tiles.open).toHaveBeenCalledWith(SCOPE, OPENER);
});

it("closes it as a change nobody pressed for, so the keyboard stays where the person is", () => {
  tiles.cellOf[POPUP] = "c1";
  const asked: boolean[] = [];
  tiles.close.mockImplementationOnce(() => void asked.push(!unasked()));
  tiles.open.mockImplementationOnce(() => void asked.push(!unasked()));
  routePopup({ key: POPUP, opener: OPENER, closed: true });
  expect(asked).toEqual([false, false]);
});

it("does nothing in a window that holds no opener", () => {
  tiles.cellOf = {};
  routePopup({ key: POPUP, opener: OPENER, closed: false });
  routePopup({ key: POPUP, opener: OPENER, closed: true });
  expect(tiles.open).not.toHaveBeenCalled();
  expect(tiles.close).not.toHaveBeenCalled();
});
