// SPDX-License-Identifier: MIT
/**
 * The two global panes as one state machine: each is Hidden, Shown or Full screen; one fills the
 * window at a time; a full screen never changes a saved size; Esc does nothing; a restart brings
 * both back as they were.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/features/viewer/lib/focus-cascade", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/focus-cascade")>()),
  // The toggle's focus moves are the cascade's own; here it flips the layout as it does.
  revealOrToggleTerminal: () => {
    const s = useViewerStore.getState();
    s.setLayoutMode(s.layoutMode === "viewer" ? s.lastTerminalMode : "viewer");
  },
  focusViewerContent: vi.fn(),
}));

import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { getPanelMode, setPanelMode, setPanelSize } from "@/shared/stores/panel-behaviour";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  globalPaneState,
  toggleGlobalPane,
  toggleGlobalPaneFullscreen,
  type GlobalPane,
  type GlobalPaneState,
} from "./global-panes";

const TEAM = "acme:default";
const viewer = () => useViewerStore.getState();
const states = (): [GlobalPaneState, GlobalPaneState] => [
  globalPaneState("bottom"),
  globalPaneState("right"),
];
const run = (id: string) => SHORTCUT_ACTIONS.find((a) => a.id === id)!.run();
const press = (key: string) => document.body.dispatchEvent(new KeyboardEvent("keydown", { key }));

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (cb(0), 0));
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useViewerStore.setState({
    layoutMode: "shared",
    terminalVisible: true,
    lastTerminalMode: "shared",
    rightPaneOpen: true,
    settings: { ...viewer().settings, panels: undefined },
  });
  viewer().applyLayout({ kind: "bottomSlot", on: true });
  viewer().applyLayout({ kind: "rightSlot", on: true });
  useSlotAreas.setState({ bindings: { right: "ws" as never }, focused: null });
});
afterEach(() => {
  useSlotAreas.setState({ bindings: {}, focused: null });
  viewer().applyLayout({ kind: "rightSlot", on: false });
  viewer().applyLayout({ kind: "bottomSlot", on: false });
  vi.unstubAllGlobals();
});

describe("show and hide", () => {
  it.each(["bottom", "right"] as const)("toggles the %s pane between Shown and Hidden", (pane) => {
    const at = () => globalPaneState(pane);
    expect(at()).toBe("shown");
    toggleGlobalPane(pane, TEAM);
    expect(at()).toBe("hidden");
    toggleGlobalPane(pane, TEAM);
    expect(at()).toBe("shown");
  });

  it("has fixed keys: ⌘\\ is the bottom's and ⌘J the right's, whatever has focus", () => {
    useSlotAreas.setState({ focused: "right" });
    run("viewer.toggle-terminal");
    expect(states()).toEqual(["hidden", "shown"]);
    useSlotAreas.setState({ focused: "bottom" });
    run("viewer.toggle-right-pane");
    expect(states()).toEqual(["hidden", "hidden"]);
  });
});

describe("full screen", () => {
  it.each(["bottom", "right"] as const)("fills the window with %s and gives it back", (pane) => {
    toggleGlobalPaneFullscreen(pane);
    expect(globalPaneState(pane)).toBe("fullscreen");
    toggleGlobalPaneFullscreen(pane);
    expect(globalPaneState(pane)).toBe("shown");
  });

  it("is the same in Cover and in Split", () => {
    for (const mode of ["over", "push"] as const) {
      for (const pane of ["bottom", "right"] as const) setPanelMode(pane, mode);
      for (const pane of ["bottom", "right"] as const) {
        toggleGlobalPaneFullscreen(pane);
        expect(globalPaneState(pane), `${pane} ${mode}`).toBe("fullscreen");
        // The mode is kept, so back returns to it.
        expect(getPanelMode(pane)).toBe(mode);
        toggleGlobalPaneFullscreen(pane);
        expect(globalPaneState(pane), `${pane} ${mode}`).toBe("shown");
      }
    }
  });

  it("shows a hidden pane full screen", () => {
    toggleGlobalPane("bottom", TEAM);
    expect(globalPaneState("bottom")).toBe("hidden");
    toggleGlobalPaneFullscreen("bottom");
    expect(globalPaneState("bottom")).toBe("fullscreen");
  });

  it("does nothing for the right area with no workspace in it", () => {
    useSlotAreas.setState({ bindings: {} });
    toggleGlobalPaneFullscreen("right");
    expect(states()).toEqual(["shown", "shown"]);
  });

  it("never changes a pane's saved size, so back returns to the old size", () => {
    setPanelSize("right", 0.4);
    viewer().setTerminalSplitRatio(0.3);
    const saved = () => [viewer().rightPaneRatio, viewer().terminalSplitRatio];
    const before = saved();
    for (const pane of ["bottom", "right", "bottom"] as const) {
      toggleGlobalPaneFullscreen(pane);
      expect(saved()).toEqual(before);
    }
    toggleGlobalPaneFullscreen("bottom");
    expect(saved()).toEqual(before);
    expect(states()).toEqual(["shown", "shown"]);
  });

  it("is one pane's at a time: the other pane's full-screen key moves it there", () => {
    toggleGlobalPaneFullscreen("right");
    expect(states()).toEqual(["shown", "fullscreen"]);
    toggleGlobalPaneFullscreen("bottom");
    expect(states()).toEqual(["fullscreen", "shown"]);
    toggleGlobalPaneFullscreen("right");
    expect(states()).toEqual(["shown", "fullscreen"]);
  });

  it("moves from right to bottom with ⌥⌘J then ⌘⇧\\", () => {
    run("viewer.toggle-right-full-screen");
    expect(states()).toEqual(["shown", "fullscreen"]);
    run("viewer.toggle-console");
    expect(states()).toEqual(["fullscreen", "shown"]);
  });

  it("is hidden by its own toggle, and the next show is Shown, never full screen", () => {
    for (const pane of ["bottom", "right"] as const) {
      toggleGlobalPaneFullscreen(pane);
      toggleGlobalPane(pane, TEAM);
      expect(globalPaneState(pane)).toBe("hidden");
      toggleGlobalPane(pane, TEAM);
      expect(globalPaneState(pane)).toBe("shown");
    }
  });
});

describe("a hidden pane's toggle while the other is full screen", () => {
  it.each([
    ["bottom", "right"],
    ["right", "bottom"],
  ] as const)("returns %s to Shown and shows %s", (full, hidden: GlobalPane) => {
    toggleGlobalPane(hidden, TEAM);
    toggleGlobalPaneFullscreen(full);
    expect(globalPaneState(hidden)).toBe("hidden");
    expect(globalPaneState(full)).toBe("fullscreen");
    toggleGlobalPane(hidden, TEAM);
    expect(globalPaneState(full)).toBe("shown");
    expect(globalPaneState(hidden)).toBe("shown");
  });

  it("gives the window back, hiding nothing, when the other pane is shown behind the full screen", () => {
    toggleGlobalPaneFullscreen("right");
    toggleGlobalPane("bottom", TEAM);
    expect(states()).toEqual(["shown", "shown"]);
  });
});

describe("Esc", () => {
  it("never changes the layout", () => {
    for (const pane of ["bottom", "right"] as const) {
      toggleGlobalPaneFullscreen(pane);
      const before = states();
      press("Escape");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(states()).toEqual(before);
      toggleGlobalPaneFullscreen(pane);
    }
  });
});
