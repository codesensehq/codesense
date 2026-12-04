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

import { resetTilesMainWorkspaceForTests, tilesMainWorkspaceEnabled } from "./tiles-main-workspace";

const saved = (tilesMainWorkspace: unknown) => ({ viewer: { settings: { tilesMainWorkspace } } });

afterEach(() => {
  resetTilesMainWorkspaceForTests();
  h.tiles = true;
  h.bottom = true;
  h.prefs.mockReset();
  h.prefs.mockResolvedValue({});
  delete window.__CODESENSE_CHANNEL__;
});

describe("tilesMainWorkspaceEnabled", () => {
  it("is the saved setting with tiles and the bottom slot on", async () => {
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(true);
    resetTilesMainWorkspaceForTests();
    window.__CODESENSE_CHANNEL__ = "internal";
    h.prefs.mockResolvedValue(saved(false));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(false);
  });

  it("is off with tiles off, whatever is saved, and reads no setting", async () => {
    h.tiles = false;
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(false);
    expect(h.prefs).not.toHaveBeenCalled();
  });

  it("is off with the bottom slot off, whatever is saved, and reads no setting", async () => {
    h.bottom = false;
    window.__CODESENSE_CHANNEL__ = "internal";
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(false);
    expect(h.prefs).not.toHaveBeenCalled();
  });

  it("unset, is on only in a test build", async () => {
    window.__CODESENSE_CHANNEL__ = "internal";
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(true);
    for (const channel of ["beta", "stable", undefined]) {
      resetTilesMainWorkspaceForTests();
      window.__CODESENSE_CHANNEL__ = channel;
      await expect(tilesMainWorkspaceEnabled(), String(channel)).resolves.toBe(false);
    }
  });

  it("is off when the read fails or the value is not a boolean", async () => {
    window.__CODESENSE_CHANNEL__ = "beta";
    h.prefs.mockRejectedValue(new Error("unavailable"));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(false);
    resetTilesMainWorkspaceForTests();
    h.prefs.mockResolvedValue(saved("on"));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(false);
  });

  it("reads once and keeps the answer for the session", async () => {
    h.prefs.mockResolvedValue(saved(true));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(true);
    h.prefs.mockResolvedValue(saved(false));
    await expect(tilesMainWorkspaceEnabled()).resolves.toBe(true);
    expect(h.prefs).toHaveBeenCalledTimes(1);
  });
});
