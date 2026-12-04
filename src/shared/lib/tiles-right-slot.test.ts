// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tiles: true,
  bottom: true,
  prefs: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
}));
vi.mock("./tiles-enabled", () => ({ tilesEnabled: async () => h.tiles }));
vi.mock("./tiles-bottom-slot", () => ({ tilesBottomSlotEnabled: async () => h.bottom }));
vi.mock("@/features/dashboard/lib/prefs-client", () => ({ readPrefsState: h.prefs }));

import { resetTilesRightSlotForTests, tilesRightSlotEnabled } from "./tiles-right-slot";

const saved = (tilesRightSlot: unknown) => ({ viewer: { settings: { tilesRightSlot } } });

afterEach(() => {
  resetTilesRightSlotForTests();
  h.tiles = true;
  h.bottom = true;
  h.prefs.mockReset();
  h.prefs.mockResolvedValue({});
  delete window.__CODESENSE_CHANNEL__;
});

describe("tilesRightSlotEnabled", () => {
  it("is on only with tiles, the bottom slot and the saved setting all on", async () => {
    for (const [tiles, bottom, setting, on] of [
      [true, true, true, true],
      [false, true, true, false],
      [true, false, true, false],
      [false, false, true, false],
      [true, true, false, false],
    ] as const) {
      resetTilesRightSlotForTests();
      h.tiles = tiles;
      h.bottom = bottom;
      h.prefs.mockResolvedValue(saved(setting));
      await expect(tilesRightSlotEnabled(), `${tiles} ${bottom} ${setting}`).resolves.toBe(on);
    }
  });

  it("reads no setting with tiles or the bottom slot off", async () => {
    h.bottom = false;
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesRightSlotEnabled()).resolves.toBe(false);
    expect(h.prefs).not.toHaveBeenCalled();
  });

  it("is the saved setting, whatever the channel", async () => {
    window.__CODESENSE_CHANNEL__ = "internal";
    h.prefs.mockResolvedValue(saved(false));
    await expect(tilesRightSlotEnabled()).resolves.toBe(false);
    resetTilesRightSlotForTests();
    window.__CODESENSE_CHANNEL__ = "beta";
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesRightSlotEnabled()).resolves.toBe(true);
  });

  it("unset, is off in every channel", async () => {
    for (const channel of ["internal", "beta", "stable", undefined]) {
      resetTilesRightSlotForTests();
      window.__CODESENSE_CHANNEL__ = channel;
      await expect(tilesRightSlotEnabled(), String(channel)).resolves.toBe(false);
    }
  });

  it("is off when the read fails or the value is not a boolean", async () => {
    h.prefs.mockRejectedValue(new Error("unavailable"));
    await expect(tilesRightSlotEnabled()).resolves.toBe(false);
    resetTilesRightSlotForTests();
    h.prefs.mockResolvedValue(saved("on"));
    await expect(tilesRightSlotEnabled()).resolves.toBe(false);
  });

  it("reads once and keeps the answer for the session", async () => {
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesRightSlotEnabled()).resolves.toBe(true);
    h.prefs.mockResolvedValue(saved(false));
    await expect(tilesRightSlotEnabled()).resolves.toBe(true);
    expect(h.prefs).toHaveBeenCalledTimes(1);
  });
});
