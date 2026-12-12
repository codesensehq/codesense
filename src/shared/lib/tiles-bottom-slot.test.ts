// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tiles: true,
  prefs: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
}));
vi.mock("./tiles-enabled", () => ({ tilesEnabled: async () => h.tiles }));
vi.mock("@/features/dashboard/lib/prefs-client", () => ({ readPrefsState: h.prefs }));

import { resetTilesBottomSlotForTests, tilesBottomSlotEnabled } from "./tiles-bottom-slot";

const saved = (tilesBottomSlot: unknown) => ({ viewer: { settings: { tilesBottomSlot } } });

afterEach(() => {
  resetTilesBottomSlotForTests();
  h.tiles = true;
  h.prefs.mockReset();
  h.prefs.mockResolvedValue({});
  delete window.__CODESENSE_CHANNEL__;
});

describe("tilesBottomSlotEnabled", () => {
  it("is the saved setting with tiles on", async () => {
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesBottomSlotEnabled()).resolves.toBe(true);
    resetTilesBottomSlotForTests();
    window.__CODESENSE_CHANNEL__ = "internal";
    h.prefs.mockResolvedValue(saved(false));
    await expect(tilesBottomSlotEnabled()).resolves.toBe(false);
  });

  it("is off with tiles off, whatever is saved, and reads no setting", async () => {
    h.tiles = false;
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesBottomSlotEnabled()).resolves.toBe(false);
    expect(h.prefs).not.toHaveBeenCalled();
  });

  it("unset, is on only in a test build", async () => {
    window.__CODESENSE_CHANNEL__ = "internal";
    await expect(tilesBottomSlotEnabled()).resolves.toBe(true);
    for (const channel of ["beta", "stable", undefined]) {
      resetTilesBottomSlotForTests();
      window.__CODESENSE_CHANNEL__ = channel;
      await expect(tilesBottomSlotEnabled(), String(channel)).resolves.toBe(false);
    }
  });

  it("is off when the read fails or the value is not a boolean", async () => {
    window.__CODESENSE_CHANNEL__ = "beta";
    h.prefs.mockRejectedValue(new Error("unavailable"));
    await expect(tilesBottomSlotEnabled()).resolves.toBe(false);
    resetTilesBottomSlotForTests();
    h.prefs.mockResolvedValue(saved("on"));
    await expect(tilesBottomSlotEnabled()).resolves.toBe(false);
  });

  it("reads once and keeps the answer for the session", async () => {
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesBottomSlotEnabled()).resolves.toBe(true);
    h.prefs.mockResolvedValue(saved(false));
    await expect(tilesBottomSlotEnabled()).resolves.toBe(true);
    expect(h.prefs).toHaveBeenCalledTimes(1);
  });
});
