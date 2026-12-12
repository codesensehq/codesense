// SPDX-License-Identifier: MIT
/**
 * An action that does nothing in this layout (`unlisted`, here a test action) has no Settings row,
 * so its chord holds against no other action: binding that chord elsewhere is no conflict, and
 * releases it from the hidden action, which Reset gives back.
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

import {
  findConflict,
  setDynamicShortcutActions,
  type ShortcutAction,
} from "@/shared/lib/shortcuts/registry";

import { useShortcutsStore } from "./shortcuts-store";

const TOGGLE = "test.layout-only-toggle";
const CHORD = "CmdOrCtrl+Shift+Alt+F9";
/** An action that does nothing while `off` (what the bottom slot's full-screen toggle was). */
let off = false;
const slot = (on: boolean) => {
  off = on;
  // The registry caches the resolved chords on the action list: a new list draws them again.
  setDynamicShortcutActions([layoutOnlyToggle()]);
};
const layoutOnlyToggle = (): ShortcutAction => ({
  id: TOGGLE,
  label: "Layout-only toggle",
  defaultKeystroke: CHORD,
  scope: "global",
  windowScope: "main",
  unlisted: () => (off ? "Does nothing in this layout." : undefined),
  run: () => {},
});

beforeEach(async () => {
  slot(false);
  useShortcutsStore.setState({ shortcuts: {}, stateLoaded: false });
  await useShortcutsStore
    .getState()
    .loadPersistedState({ shortcuts: { version: 2, shortcuts: {} } });
});

afterEach(() => {
  slot(false);
  setDynamicShortcutActions([]);
});

it("in the layout where it acts, the toggle's chord is taken", () => {
  expect(findConflict(CHORD, {}, "settings.open")).toBe(TOGGLE);
  const result = useShortcutsStore.getState().setShortcut("settings.open", CHORD);
  expect(result).toMatchObject({ ok: false, reason: "conflict", conflictsWith: TOGGLE });
});

it("while it does nothing, binding the hidden toggle's chord is no conflict and releases it", () => {
  slot(true);
  expect(findConflict(CHORD, {}, "settings.open")).toBeNull();
  expect(useShortcutsStore.getState().setShortcut("settings.open", CHORD)).toEqual({ ok: true });
  expect(useShortcutsStore.getState().shortcuts).toMatchObject({
    "settings.open": CHORD,
    [TOGGLE]: "",
  });
});

it("while it does nothing, taking the chord releases it the same way", () => {
  slot(true);
  const taken = useShortcutsStore.getState().takeShortcut("settings.open", CHORD);
  expect(taken).toMatchObject({ ok: true, displaced: null });
  expect(useShortcutsStore.getState().shortcuts[TOGGLE]).toBe("");
});
