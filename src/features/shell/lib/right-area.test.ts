// SPDX-License-Identifier: MIT
/**
 * Showing and hiding the right area, and where focus goes: hiding with focus in right moves it to
 * main, never the page; showing focuses right (its workspace ▾ with nothing bound); with no stop in right to take
 * it (no context repo), main. ⌘J under the right slot is the right area's toggle, listed in ⌘K's
 * View group; ⌘K's change workspace shows a hidden area before its ▾ opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));
const cascade = vi.hoisted(() => ({ focusViewerContent: vi.fn() }));
vi.mock("@/features/viewer/lib/focus-cascade", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/focus-cascade")>()),
  focusViewerContent: cascade.focusViewerContent,
}));

import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  RIGHT_SLOT_STOP,
  focusedLandmarkStop,
  registerLandmark,
  type LandmarkStop,
} from "@/shared/tiling/landmarks";

import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { registerAreaSwitcherOpener } from "@/features/viewer/lib/area-switcher-opener";
import { getPanelFullscreen } from "@/shared/stores/panel-behaviour";

import { openAreaSwitcher, setRightAreaFullscreen, setRightAreaOpen } from "./right-area";

let cleanups: Array<() => void> = [];
/** A stop in the page holding one button, which it returns. */
function stop(name: LandmarkStop): HTMLButtonElement {
  const el = document.body.appendChild(document.createElement("div"));
  const button = el.appendChild(document.createElement("button"));
  cleanups.push(registerLandmark(name, el));
  return button;
}

function rightSlotOn() {
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
  useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
}

beforeEach(() => {
  // The frame after the commit, at once.
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => (run(0), 0));
  cascade.focusViewerContent.mockClear();
  useViewerStore.setState({ rightPaneOpen: true });
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
});

describe("setRightAreaOpen", () => {
  it("hiding with focus in right moves it to main, never the page", () => {
    stop("nav");
    stop(RIGHT_SLOT_STOP).focus();
    setRightAreaOpen(false);
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
    expect(cascade.focusViewerContent).toHaveBeenCalledTimes(1);
    // The team view's document took none here: its nav does.
    expect(focusedLandmarkStop()).toBe("nav");
  });

  it("hiding with focus elsewhere leaves it there", () => {
    const main = stop("nav");
    stop(RIGHT_SLOT_STOP);
    main.focus();
    setRightAreaOpen(false);
    expect(cascade.focusViewerContent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(main);
  });

  it("showing focuses right: its stop (its ▾) with nothing bound", () => {
    useViewerStore.setState({ rightPaneOpen: false });
    stop(RIGHT_SLOT_STOP);
    setRightAreaOpen(true);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    expect(focusedLandmarkStop()).toBe(RIGHT_SLOT_STOP);
  });

  it("showing with no stop in right to take focus (no context repo) puts it in main", () => {
    useViewerStore.setState({ rightPaneOpen: false });
    stop("nav");
    setRightAreaOpen(true);
    expect(focusedLandmarkStop()).toBe("nav");
  });
});

describe("openAreaSwitcher", () => {
  it("opens the area's ▾ at once while it is drawn", () => {
    const open = vi.fn();
    const show = vi.fn();
    cleanups.push(registerAreaSwitcherOpener("an-area", open));
    openAreaSwitcher("an-area", show);
    expect(open).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
  });

  it("shows a hidden area first, so its ▾ has a place to draw", () => {
    const open = vi.fn();
    openAreaSwitcher("an-area", () => cleanups.push(registerAreaSwitcherOpener("an-area", open)));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("⌘J under the right slot", () => {
  const toggle = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-right-pane")!;
  beforeEach(() => useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" }));

  it("is ⌘K's View row only with the right slot on", () => {
    expect(toggle().palette).toBeUndefined();
    rightSlotOn();
    expect(toggle().palette).toBe("View");
  });

  it("hides and shows the right area, with focus moving as it goes", () => {
    rightSlotOn();
    stop("nav");
    stop(RIGHT_SLOT_STOP).focus();
    toggle().run();
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
    expect(focusedLandmarkStop()).toBe("nav");
    toggle().run();
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    expect(focusedLandmarkStop()).toBe(RIGHT_SLOT_STOP);
  });
});

describe("setRightAreaFullscreen", () => {
  afterEach(() => {
    useSlotAreas.setState({ bindings: {}, focused: null });
    useViewerStore.setState((s) => ({ settings: { ...s.settings, panels: undefined } }));
  });
  const bind = () => useSlotAreas.setState({ bindings: { right: "ws" as never } });

  it("does nothing with no workspace in right to fill the window with", () => {
    setRightAreaFullscreen(true);
    expect(getPanelFullscreen("right")).toBe(false);
  });

  it("shows a hidden right first, then fills the window; hiding gives the window back", () => {
    bind();
    useViewerStore.setState({ rightPaneOpen: false });
    setRightAreaFullscreen(true);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    expect(getPanelFullscreen("right")).toBe(true);
    setRightAreaOpen(false);
    expect(getPanelFullscreen("right")).toBe(false);
  });

  it("gives the window back when asked", () => {
    bind();
    setRightAreaFullscreen(true);
    setRightAreaFullscreen(false);
    expect(getPanelFullscreen("right")).toBe(false);
  });
});

describe("⌥⌘J, the right area's full screen", () => {
  const toggle = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-right-full-screen")!;
  beforeEach(() => {
    useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
    useSlotAreas.setState({ bindings: { right: "ws" as never } });
  });
  afterEach(() => {
    useSlotAreas.setState({ bindings: {}, focused: null });
    useViewerStore.setState((s) => ({ settings: { ...s.settings, panels: undefined } }));
  });

  it("is the right area's whatever has focus, and gives the window back", () => {
    expect(toggle().defaultKeystroke).toBe("CmdOrCtrl+Alt+J");
    rightSlotOn();
    expect(toggle().available?.()).toBe(true);
    // Focus elsewhere, or in the bottom: the key still acts on right.
    useSlotAreas.setState({ focused: null });
    toggle().run();
    expect(getPanelFullscreen("right")).toBe(true);
    useSlotAreas.setState({ focused: "bottom" });
    toggle().run();
    expect(getPanelFullscreen("right")).toBe(false);
  });

  it("is gone without the right slot", () => {
    expect(toggle().available?.()).toBe(false);
  });
});
