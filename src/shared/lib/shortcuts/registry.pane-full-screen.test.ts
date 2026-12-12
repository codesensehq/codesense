// SPDX-License-Identifier: MIT
/**
 * Toggle Pane Full Screen maximises a panel of the right pane, which tiles don't have. With tiles on
 * it is gone: no Settings → Shortcuts row, no menu item, and a chord the user bound to it does
 * nothing. With tiles off it is listed and acts as today. The action stays registered either way,
 * so a saved override on its id survives a session with tiles off.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ on: false, reads: 0, gate: null as Promise<void> | null }));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: async () => {
    flag.reads += 1;
    if (flag.gate) await flag.gate;
    return flag.on;
  },
}));

import { shortcutRowSpecs } from "@/features/settings/components/shortcuts-section";
import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";

import { isDispatchable } from "./is-dispatchable";
import { SHORTCUT_ACTIONS } from "./registry";

const readsAtImport = flag.reads;

const FULL_SCREEN = "viewer.toggle-pane-full-screen";
const action = () => {
  const found = SHORTCUT_ACTIONS.find((a) => a.id === FULL_SCREEN);
  if (!found) throw new Error(`${FULL_SCREEN} not registered`);
  return found;
};
const listed = () => shortcutRowSpecs().some((row) => row.key === FULL_SCREEN);
/** A user-bound chord on it, pressed with a team open. */
const chordFires = () =>
  isDispatchable(action(), {
    settingsPanelOpen: false,
    hasActiveWorkspace: true,
    hasTeam: true,
    rowPopupFocused: false,
  });

beforeEach(() => {
  resetTileKeysForTests();
  flag.gate = null;
});

describe("Toggle Pane Full Screen with tiles on", () => {
  beforeEach(async () => {
    flag.on = true;
    await readTileKeysFlag();
  });

  it("is hidden, so the native menu and Settings → Shortcuts leave it out", () => {
    expect(action().hidden?.()).toBe(true);
    expect(listed()).toBe(false);
  });

  it("a chord the user bound to it does not fire", () => {
    expect(action().available?.()).toBe(false);
    expect(chordFires()).toBe(false);
  });

  it("stays registered with its menu path and no default chord", () => {
    expect(action().menuPath).toEqual(["View", "Toggle Pane Full Screen"]);
    expect(action().defaultKeystroke).toBe("");
  });
});

describe("Toggle Pane Full Screen with tiles off", () => {
  beforeEach(async () => {
    flag.on = false;
    await readTileKeysFlag();
  });

  it("is listed in Settings → Shortcuts and the menu, as today", () => {
    expect(action().hidden?.() ?? false).toBe(false);
    expect(listed()).toBe(true);
  });

  it("a chord the user bound to it fires, as today", () => {
    expect(chordFires()).toBe(true);
  });
});

describe("Toggle Pane Full Screen while the flag read is pending", () => {
  it("is listed until the read settles on, then gone", async () => {
    flag.on = true;
    let release = () => {};
    flag.gate = new Promise<void>((resolve) => (release = resolve));
    expect(listed()).toBe(true);
    release();
    await readTileKeysFlag();
    expect(listed()).toBe(false);
  });

  it("asks for no flag while the registry loads", () => {
    expect(readsAtImport).toBe(0);
  });
});
