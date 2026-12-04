// SPDX-License-Identifier: MIT
/**
 * An action that does nothing in this layout (the bottom slot's full-screen toggle) has no Settings row,
 * so its chord holds against no other action: binding that chord elsewhere is no conflict, and
 * releases it from the hidden toggle, which Reset gives back.
 */
vi.mock("@/features/dashboard/lib/prefs-client", () => ({ readPrefsState: async () => ({}) }));
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  loadAppState: async () => "{}",
  saveAppState: async () => {},
  patchAppStateKeys: async () => {},
  rebuildMenu: async () => {},
}));
vi.mock("@/shared/lib/current-window", () => ({ isMainWindow: () => true }));

import { findConflict } from "@/shared/lib/shortcuts/registry";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { useShortcutsStore } from "./shortcuts-store";

const TOGGLE = "viewer.toggle-console";
const CHORD = "CmdOrCtrl+Shift+\\";
const slot = (on: boolean) => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on });

beforeEach(async () => {
  useShortcutsStore.setState({ shortcuts: {}, stateLoaded: false });
  await useShortcutsStore
    .getState()
    .loadPersistedState({ shortcuts: { version: 2, shortcuts: {} } });
});

afterEach(() => slot(false));

it("in the classic layout, the toggle's chord is taken", () => {
  expect(findConflict(CHORD, {}, "settings.open")).toBe(TOGGLE);
  const result = useShortcutsStore.getState().setShortcut("settings.open", CHORD);
  expect(result).toMatchObject({ ok: false, reason: "conflict", conflictsWith: TOGGLE });
});

it("with the bottom slot, binding the hidden toggle's chord is no conflict and releases it", () => {
  slot(true);
  expect(findConflict(CHORD, {}, "settings.open")).toBeNull();
  expect(useShortcutsStore.getState().setShortcut("settings.open", CHORD)).toEqual({ ok: true });
  expect(useShortcutsStore.getState().shortcuts).toMatchObject({
    "settings.open": CHORD,
    [TOGGLE]: "",
  });
});

it("with the bottom slot, taking the chord releases it the same way", () => {
  slot(true);
  const taken = useShortcutsStore.getState().takeShortcut("settings.open", CHORD);
  expect(taken).toMatchObject({ ok: true, displaced: null });
  expect(useShortcutsStore.getState().shortcuts[TOGGLE]).toBe("");
});
