// SPDX-License-Identifier: MIT
/** A satellite's keys: a key that needs `main` shows it, forwards once and is prevented; a key
 *  that acts in the satellite runs there; a dashboard command's chord is left alone. */
import { fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const order: string[] = [];
  return {
    order,
    emitTo: vi.fn(async (_target: string, _event: string, payload: { id: string }) => {
      order.push(`emitTo ${payload.id}`);
    }),
    windowShowMain: vi.fn(async () => {
      order.push("window_show_main");
    }),
    endWorkspace: vi.fn(async () => {}),
    hideWorkspace: vi.fn(),
    focusLandmark: vi.fn(),
    windowCloseItem: vi.fn(async () => true),
    windowCloseSelf: vi.fn(async () => {}),
    toastError: vi.fn(),
  };
});

vi.mock("@/shared/hooks/use-active-workspace-context", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/hooks/use-active-workspace-context")>()),
  focusedWorkspaceOf: () => ({ id: "ws-1" }),
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: mocks.toastError }) }));

vi.mock("@tauri-apps/api/event", async (importActual) => ({
  ...(await importActual<typeof import("@tauri-apps/api/event")>()),
  emitTo: mocks.emitTo,
}));
vi.mock("@/tauri/commands", async (importActual) => ({
  ...(await importActual<typeof import("@/tauri/commands")>()),
  windowShowMain: mocks.windowShowMain,
  windowCloseItem: mocks.windowCloseItem,
  windowCloseSelf: mocks.windowCloseSelf,
}));
vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  currentWindowLabel: () => "pane-1",
  isMainWindow: () => false,
}));
vi.mock("@/features/viewer/lib/terminal-close", async (importActual) => ({
  ...(await importActual<typeof import("@/features/viewer/lib/terminal-close")>()),
  endWorkspace: mocks.endWorkspace,
  hideWorkspace: mocks.hideWorkspace,
}));
vi.mock("@/shared/tiling/landmarks", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/tiling/landmarks")>()),
  focusLandmark: mocks.focusLandmark,
}));
// F6 is a tile key: on here, so it matches.
vi.mock("@/features/viewer/lib/tile-key-actions", async (importActual) => ({
  ...(await importActual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => true,
}));

import { setDynamicShortcutActions, type ShortcutAction } from "@/shared/lib/shortcuts/registry";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";
import { restorePlatform, setPlatform } from "@/test/platform";

import { TAB_ITEM_KIND } from "./item-key";
import { satelliteGate, useSatelliteShortcutHandler } from "./satellite-shortcuts";
import { setShellShown } from "./shell-shown";
import { installSliceSource, type SliceView } from "./slice";

const TAB: SliceView = {
  label: "pane-1",
  layoutRef: null,
  items: [{ kind: TAB_ITEM_KIND, team: "acme", id: "/notes/plan.md" }],
};
const EMPTY: SliceView = { ...TAB, items: [] };

const SHELL: SliceView = { ...TAB, shell: true, layoutRef: "org:group-file", items: [] };

let slice: SliceView = TAB;
installSliceSource({ current: () => slice, subscribe: () => () => {} });

/** Presses a ⌘ chord in the satellite; returns whether it was prevented. */
function press(
  key: string,
  code: string,
  mods: { shiftKey?: boolean; altKey?: boolean } = {},
): boolean {
  return !fireEvent.keyDown(document.body, { key, code, metaKey: true, ...mods });
}

/** Lets the show-then-forward chain settle. */
const settle = () => vi.waitFor(() => expect(mocks.emitTo).toHaveBeenCalled());

beforeEach(() => {
  setPlatform("MacIntel");
  slice = TAB;
  setShellShown(null);
  mocks.order.length = 0;
  vi.clearAllMocks();
  useShortcutsStore.setState({ shortcuts: {} });
  renderHook(() => useSatelliteShortcutHandler());
});

afterEach(() => {
  setDynamicShortcutActions([]);
  restorePlatform();
});

describe("a satellite's keyboard", () => {
  it("shows main for ⌘⇧P, forwards it once and prevents the key, in that order", async () => {
    const prevented = press("P", "KeyP", { shiftKey: true });
    await settle();
    expect(prevented).toBe(true);
    expect(mocks.order).toEqual(["window_show_main", "emitTo nav.open-command-palette"]);
  });

  it("forwards ⌘T from a tab satellite once", async () => {
    press("t", "KeyT");
    await settle();
    expect(mocks.order).toEqual(["window_show_main", "emitTo viewer.new-terminal-tab"]);
  });

  it("forwards ⌘D from an empty satellite once", async () => {
    slice = EMPTY;
    press("d", "KeyD");
    await settle();
    expect(mocks.order).toEqual(["window_show_main", "emitTo viewer.split-terminal"]);
  });

  it.each([
    ["⌘⇧⌫", "Backspace", "Backspace", "viewer.hard-close-workspace"],
    ["⌘⇧W", "W", "KeyW", "viewer.close-workspace"],
  ])(
    "forwards %s from a tab satellite once and ends or hides nothing there",
    async (_n, key, code, id) => {
      press(key, code, { shiftKey: true });
      await settle();
      expect(mocks.emitTo).toHaveBeenCalledExactlyOnceWith("main", "menu:action", {
        id,
        source: "menu",
      });
      expect(mocks.endWorkspace).not.toHaveBeenCalled();
      expect(mocks.hideWorkspace).not.toHaveBeenCalled();
    },
  );

  it("walks the satellite's own regions on F6 and does not show or reach main", () => {
    expect(!fireEvent.keyDown(document.body, { key: "F6", code: "F6" })).toBe(true);
    expect(mocks.focusLandmark).toHaveBeenCalledExactlyOnceWith(1);
    expect(mocks.windowShowMain).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("closes a tab satellite's item on ⌘W and forwards nothing", () => {
    expect(press("w", "KeyW")).toBe(true);
    expect(mocks.windowCloseItem).toHaveBeenCalledExactlyOnceWith(TAB.items[0]);
    expect(mocks.windowCloseSelf).not.toHaveBeenCalled();
    expect(mocks.windowShowMain).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("closes an empty satellite's window on ⌘W and forwards nothing", async () => {
    slice = EMPTY;
    expect(press("w", "KeyW")).toBe(true);
    await vi.waitFor(() => expect(mocks.windowCloseSelf).toHaveBeenCalledOnce());
    expect(mocks.windowCloseItem).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("does not claim a dashboard command's chord", () => {
    const CHORD = "CmdOrCtrl+Alt+Shift+Y";
    const run = vi.fn();
    const command: ShortcutAction = {
      id: "dashboard:acme/board/refresh",
      label: "Refresh",
      defaultKeystroke: CHORD,
      scope: "global",
      windowScope: "main",
      command: {
        dashboard: "acme/board",
        dashboardTitle: "Board",
        dashboardScope: "team",
        humanOnly: false,
        active: true,
      },
      run,
    };
    setDynamicShortcutActions([command]);
    expect(press("y", "KeyY", { shiftKey: true, altKey: true })).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(mocks.windowShowMain).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });
});

describe("a workspace or group window's keyboard", () => {
  beforeEach(() => {
    slice = SHELL;
  });

  it.each([
    ["⌘T", "t", "KeyT", {}],
    ["⌘D", "d", "KeyD", {}],
    ["⌘F", "f", "KeyF", {}],
    ["⌘⇧K", "K", "KeyK", { shiftKey: true }],
    ["⌘1", "1", "Digit1", {}],
    ["⌘⇧]", "]", "BracketRight", { shiftKey: true }],
  ])("%s acts here and never shows or reaches main", (_n, key, code, mods) => {
    press(key, code, mods);
    expect(mocks.windowShowMain).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("⌘⇧W moves into the main window by closing this one, with no forward", async () => {
    press("W", "KeyW", { shiftKey: true });
    await vi.waitFor(() => expect(mocks.windowCloseSelf).toHaveBeenCalledOnce());
    expect(mocks.emitTo).not.toHaveBeenCalled();
    expect(mocks.hideWorkspace).not.toHaveBeenCalled();
  });

  it("⌘⇧⌫ in a group toasts and ends nothing", () => {
    setShellShown("group");
    expect(press("Backspace", "Backspace", { shiftKey: true })).toBe(true);
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("A group has no sessions to end");
    expect(mocks.endWorkspace).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("⌘⇧⌫ in a workspace window runs here and never forwards", () => {
    setShellShown("home");
    press("Backspace", "Backspace", { shiftKey: true });
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.emitTo).not.toHaveBeenCalled();
    expect(mocks.windowShowMain).not.toHaveBeenCalled();
  });

  it("⌘W with no tile focused closes the window and forwards nothing", async () => {
    expect(press("w", "KeyW")).toBe(true);
    await vi.waitFor(() => expect(mocks.windowCloseSelf).toHaveBeenCalledOnce());
    expect(mocks.emitTo).not.toHaveBeenCalled();
  });

  it("gates on this window's own team and focused workspace", () => {
    const gate = satelliteGate();
    expect(gate.settingsPanelOpen).toBe(false);
    expect(gate.rowPopupFocused).toBe(false);
    expect(typeof gate.hasActiveWorkspace).toBe("boolean");
  });
});

describe("satelliteGate", () => {
  it("gates no workspace or team key and holds no Settings tab or row popup", () => {
    expect(satelliteGate()).toEqual({
      settingsPanelOpen: false,
      hasActiveWorkspace: true,
      hasTeam: true,
      rowPopupFocused: false,
    });
  });
});
