// SPDX-License-Identifier: MIT
/**
 * ⌃⌘1…9, the group switch keys: they parse, format and match as ⌃ held with ⌘, and a ⌃⌘N press
 * runs the group switch, never the ⌘N workspace jump or a ⌥⌘N key. Mac only: off macOS no ⌃⌘
 * chord exists.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const switched = vi.hoisted(() => ({ keys: [] as number[] }));
vi.mock("@/features/viewer/lib/group-menu", () => ({
  GROUP_KEY_COUNT: 9,
  switchToGroupKey: async (_team: string, n: number) => {
    switched.keys.push(n);
    return true;
  },
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => true,
}));
vi.mock("@/shared/hooks/use-active-workspace-context", async (actual) => ({
  ...(await actual<typeof import("@/shared/hooks/use-active-workspace-context")>()),
  getActiveWorkspaceContext: () => ({
    teamKey: "acme:default",
    workspace: { id: "w1", kind: "generic", cwd: "/w1", status: "ready" },
    sourceRepoSlug: null,
    repoPath: null,
  }),
}));

import { matchShortcut } from "@/shared/hooks/use-shortcut-handler";
import { keydown } from "@/test/keydown";
import { restorePlatform, setPlatform } from "@/test/platform";

import {
  ariaKeyshortcuts,
  formatKeystroke,
  formatKeystrokeDisplay,
  keystrokeFromEvent,
  matchesKeystroke,
  parseKeystroke,
} from "./keystroke";
import { findConflict, resolveBindings, SHORTCUT_ACTIONS } from "./registry";

const gate = {
  settingsPanelOpen: false,
  hasActiveWorkspace: true,
  hasTeam: true,
  rowPopupFocused: false,
};
const press = (n: number, mods: KeyboardEventInit) =>
  keydown({ key: String(n), code: `Digit${n}`, ...mods });
const ctrlCmd = { ctrlKey: true, metaKey: true };
const ids = Array.from({ length: 9 }, (_, i) => `viewer.switch-group-${i + 1}`);

beforeEach(() => {
  setPlatform("MacIntel");
  switched.keys = [];
});
afterEach(restorePlatform);

describe("⌃⌘N", () => {
  it("parses, formats and round-trips from a key press", () => {
    expect(parseKeystroke("Ctrl+CmdOrCtrl+2")).toEqual({
      ctrl: true,
      cmdOrCtrl: true,
      shift: false,
      alt: false,
      key: "2",
    });
    expect(formatKeystroke(parseKeystroke("Ctrl+CmdOrCtrl+2"))).toBe("Ctrl+CmdOrCtrl+2");
    expect(formatKeystrokeDisplay("Ctrl+CmdOrCtrl+2")).toBe("⌃⌘2");
    expect(ariaKeyshortcuts("Ctrl+CmdOrCtrl+2")).toBe("Control+Meta+2");
    expect(keystrokeFromEvent(press(2, ctrlCmd))).toBe("Ctrl+CmdOrCtrl+2");
  });

  it("matches ⌃⌘N only, on a Mac", () => {
    expect(matchesKeystroke(press(2, ctrlCmd), "Ctrl+CmdOrCtrl+2")).toBe(true);
    expect(matchesKeystroke(press(2, { metaKey: true }), "Ctrl+CmdOrCtrl+2")).toBe(false);
    expect(matchesKeystroke(press(2, { ...ctrlCmd, altKey: true }), "Ctrl+CmdOrCtrl+2")).toBe(
      false,
    );
    setPlatform("Win32");
    expect(matchesKeystroke(press(2, ctrlCmd), "Ctrl+CmdOrCtrl+2")).toBe(false);
  });
});

describe("the group switch keys", () => {
  it("are nine actions on ⌃⌘1…9, run in a workspace or group window and forwarded from no other", () => {
    const bindings = resolveBindings({});
    expect(ids.map((id) => bindings.get(id)?.keystroke)).toEqual(
      Array.from({ length: 9 }, (_, i) => `Ctrl+CmdOrCtrl+${i + 1}`),
    );
    for (const id of ids) {
      const action = SHORTCUT_ACTIONS.find((a) => a.id === id)!;
      expect(action.windowScope, id).toBe("focused");
      expect(
        action.satellite?.({ label: "pane-a", kind: "tab" }, () => {}),
        id,
      ).toBe("forward");
      expect(
        action.satellite?.({ label: "pane-a", kind: "shell" }, () => {}),
        id,
      ).toBe("done");
    }
  });

  it("collide with no other action", () => {
    const bindings = resolveBindings({});
    for (const id of ids) expect(findConflict(bindings.get(id)!.keystroke, {}, id), id).toBeNull();
  });

  it("run the group switch on ⌃⌘N, while ⌘N jumps and ⌥⌘N stays a tab key", () => {
    expect(matchShortcut(press(2, ctrlCmd), {}, gate)?.id).toBe("viewer.switch-group-2");
    expect(matchShortcut(press(2, { metaKey: true }), {}, gate)?.id).toBe(
      "viewer.jump-workspace-2",
    );
    expect(matchShortcut(press(2, { metaKey: true, altKey: true }), {}, gate)?.id).not.toMatch(
      /switch-group|jump-workspace/,
    );
  });

  it("switch to the Nth group", async () => {
    SHORTCUT_ACTIONS.find((a) => a.id === "viewer.switch-group-3")!.run();
    await Promise.resolve();
    expect(switched.keys).toEqual([3]);
  });
});
