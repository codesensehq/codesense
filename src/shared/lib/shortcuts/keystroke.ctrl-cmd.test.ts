// SPDX-License-Identifier: MIT
/**
 * ⌃⌘1…9 are no shortcut: the saved tile layouts they switched became named workspaces, and the
 * keys left the registry and the shortcut help. ⌘1…9 still jump to the Nth workspace in strip
 * order. The ⌃⌘ chord itself still parses, formats and matches as ⌃ held with ⌘, on a Mac.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { useViewerStore } from "@/shared/stores/viewer-store";

import { resolveBindings, SHORTCUT_ACTIONS } from "./registry";

const gate = {
  settingsPanelOpen: false,
  hasActiveWorkspace: true,
  hasTeam: true,
  rowPopupFocused: false,
};
const press = (n: number, mods: KeyboardEventInit) =>
  keydown({ key: String(n), code: `Digit${n}`, ...mods });
const ctrlCmd = { ctrlKey: true, metaKey: true };
const digits = Array.from({ length: 9 }, (_, i) => i + 1);

beforeEach(() => {
  setPlatform("MacIntel");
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

describe("⌃⌘1…9", () => {
  it("are gone from the registry: no action is bound to them or named for a group switch", () => {
    expect(SHORTCUT_ACTIONS.filter((a) => /switch-group/.test(a.id))).toEqual([]);
    const bindings = resolveBindings({});
    for (const n of digits)
      expect(
        [...bindings.values()].filter((b) => b.keystroke === `Ctrl+CmdOrCtrl+${n}`),
        `⌃⌘${n}`,
      ).toEqual([]);
  });

  it("do nothing when pressed", () => {
    for (const n of digits)
      expect(matchShortcut(press(n, ctrlCmd), {}, gate)?.id, `⌃⌘${n}`).toBeUndefined();
  });

  it("are gone from the shortcut help", () => {
    const manifest = readFileSync(
      join(
        process.cwd(),
        "codesense-docs/getting-started/content/arc-n-reference/shortcuts.manifest.json",
      ),
      "utf8",
    );
    expect(manifest).not.toMatch(/switch-group|⌃⌘\d/);
  });
});

describe("⌘1…9", () => {
  it("still jump to the Nth workspace in strip order, and ⌥⌘N stays a tab key", () => {
    for (const n of digits)
      expect(matchShortcut(press(n, { metaKey: true }), {}, gate)?.id, `⌘${n}`).toBe(
        `viewer.jump-workspace-${n}`,
      );
    expect(matchShortcut(press(2, { metaKey: true, altKey: true }), {}, gate)?.id).not.toMatch(
      /jump-workspace/,
    );
  });

  it("run the strip-order jump", () => {
    const jump = vi.spyOn(useViewerStore.getState(), "jumpToTrayIndex").mockReturnValue(true);
    SHORTCUT_ACTIONS.find((a) => a.id === "viewer.jump-workspace-3")!.run();
    expect(jump).toHaveBeenCalledWith("acme:default", 2);
    jump.mockRestore();
  });
});
