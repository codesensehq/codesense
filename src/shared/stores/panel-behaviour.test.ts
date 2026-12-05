// SPDX-License-Identifier: MIT
/**
 * The panel behaviour module's reader and writer: one setter for every panel, saved in the
 * settings; ⌘K's switch is offered for the bottom only while the bottom is a workspace slot.
 */
import { afterEach, describe, expect, it } from "vitest";

import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";

import { getPanelMode, setPanelMode, togglePanelMode } from "./panel-behaviour";
import { useViewerStore } from "./viewer-store";

const reset = () =>
  useViewerStore.setState((s) => ({ settings: { ...s.settings, panels: undefined } }));

describe("the panel mode setter", () => {
  afterEach(() => {
    reset();
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  });

  it("saves one panel's mode in the settings, keyed by panel, and toggles it", () => {
    expect(getPanelMode("bottom")).toBe("push");
    setPanelMode("bottom", "over");
    expect(useViewerStore.getState().settings.panels).toEqual({ bottom: { mode: "over" } });
    setPanelMode("nav", "over");
    expect(useViewerStore.getState().settings.panels).toEqual({
      bottom: { mode: "over" },
      nav: { mode: "over" },
    });
    togglePanelMode("bottom");
    expect(getPanelMode("bottom")).toBe("push");
    expect(getPanelMode("nav")).toBe("over");
    expect(getPanelMode("right")).toBe("push");
  });

  it("⌘K offers the bottom's switch only while the bottom is a workspace slot, naming the mode it switches to", () => {
    const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.panel-mode-bottom")!;
    expect(action.palette).toBe("View");
    expect(action.available?.()).toBe(false);
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    expect(action.available?.()).toBe(true);
    expect(action.paletteLabel?.()).toBe("Bottom slot: Opens over main");
    action.run();
    expect(getPanelMode("bottom")).toBe("over");
    expect(action.paletteLabel?.()).toBe("Bottom slot: Pushes main up");
  });
});
