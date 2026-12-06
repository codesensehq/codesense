// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ tiles: true, bottom: true }));
vi.mock("./tiles-enabled", () => ({ tilesEnabled: async () => h.tiles }));
vi.mock("./tiles-bottom-slot", () => ({ tilesBottomSlotEnabled: async () => h.bottom }));

import { resetTilesRightSlotForTests, tilesRightSlotEnabled } from "./tiles-right-slot";

afterEach(() => {
  resetTilesRightSlotForTests();
  h.tiles = true;
  h.bottom = true;
});

describe("tilesRightSlotEnabled", () => {
  it("follows tiles and the bottom slot: on only with both", async () => {
    for (const [tiles, bottom, on] of [
      [true, true, true],
      [false, true, false],
      [true, false, false],
      [false, false, false],
    ] as const) {
      resetTilesRightSlotForTests();
      h.tiles = tiles;
      h.bottom = bottom;
      await expect(tilesRightSlotEnabled(), `${tiles} ${bottom}`).resolves.toBe(on);
    }
  });

  it("reads once and keeps the answer for the session", async () => {
    await expect(tilesRightSlotEnabled()).resolves.toBe(true);
    h.bottom = false;
    await expect(tilesRightSlotEnabled()).resolves.toBe(true);
  });
});
