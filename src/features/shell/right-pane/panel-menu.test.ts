// SPDX-License-Identifier: MIT
import { Workflow } from "lucide-react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { getEffectiveShortcut, useShortcutsStore } from "@/shared/stores/shortcuts-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { rebuildMenu } from "@/tauri/commands";

import {
  buildMenuLabels,
  buildNavMenuEntries,
  buildPanelMenuEntries,
  handlePanelMenuAction,
  useRightPaneMenuSync,
} from "./panel-menu";
import { useSlotAreas } from "../slots/slot-areas";

import { usePanelRegistry } from "./panel-registry";
import { findPanelLocation, type RightPaneLayout } from "./right-pane-layout";

/** The tiles flag, as the app read it at boot. */
const tiles = vi.hoisted(() => ({ on: false }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => tiles.on }));

vi.mock("@/tauri/commands", () => ({
  rebuildMenu: vi.fn().mockResolvedValue(undefined),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  saveScratchNote: vi.fn().mockResolvedValue(undefined),
  loadScratchNote: vi.fn().mockResolvedValue(""),
  checkPathExists: vi.fn().mockResolvedValue(true),
  detectTools: vi
    .fn()
    .mockResolvedValue({ terminals: [], editors: [], default_terminal: "", default_editor: "" }),
}));

function layoutWith(panelId: string): RightPaneLayout {
  return {
    sections: [
      {
        id: "s1",
        group: { panelIds: [panelId], activePanelId: panelId },
        collapsed: false,
        size: 1,
      },
    ],
  };
}

beforeEach(() => {
  usePanelRegistry.setState({ panels: {} });
  useViewerStore.setState({
    rightPaneLayout: layoutWith("p1"),
    rightPaneOpen: false,
  });
});

describe("buildPanelMenuEntries", () => {
  it("derives one entry per registered panel, checked = present in the layout", () => {
    usePanelRegistry.setState({
      panels: {
        p1: { id: "p1", title: "Panel One", icon: Workflow, render: () => null },
        p2: { id: "p2", title: "Panel Two", icon: Workflow, render: () => null },
      },
    });
    const entries = buildPanelMenuEntries();
    expect(entries).toEqual([
      { id: "p1", label: "Panel One", checked: true },
      { id: "p2", label: "Panel Two", checked: false },
    ]);
  });
});

describe("buildNavMenuEntries", () => {
  beforeEach(() => {
    useShortcutsStore.setState({ shortcuts: {} });
  });

  it("surfaces exactly the curated axis representatives, in NAV_AXES order", () => {
    expect(buildNavMenuEntries().map((e) => e.id)).toEqual([
      "nav.context-back",
      "nav.context-forward",
      "viewer.cycle-workspace-next",
      "viewer.cycle-workspace-prev",
      "viewer.cycle-terminal-tab-next",
      "viewer.cycle-terminal-tab-prev",
      "viewer.cycle-epic-next",
      "viewer.cycle-epic-prev",
      "viewer.focus-pane-left",
      "viewer.focus-pane-right",
      "viewer.focus-pane-up",
      "viewer.focus-pane-down",
      "viewer.jump-root-workspace",
      "viewer.flip-last-workspace",
      // SW-UX: the management-surface openers (virtual tabs) in the Go menu.
      "nav.open-workspaces",
      "nav.open-teams",
      "nav.open-machines",
      "nav.open-source-repos",
    ]);
  });

  it("omits the nine positional workspace jumps (self-evident Cmd+1..9)", () => {
    const ids = buildNavMenuEntries().map((e) => e.id);
    expect(ids.some((id) => id.startsWith("viewer.jump-workspace-"))).toBe(false);
  });

  it("resolves each entry's live effective accelerator (no empty keystrokes)", () => {
    for (const entry of buildNavMenuEntries()) {
      expect(entry.accelerator).toBe(getEffectiveShortcut(entry.id));
      expect(entry.accelerator.length).toBeGreaterThan(0);
    }
  });

  it("labels come from the registry menu label, not a duplicate", () => {
    const byId = Object.fromEntries(buildNavMenuEntries().map((e) => [e.id, e.label]));
    expect(byId["viewer.cycle-workspace-next"]).toBe("Cycle Story Workspace Next");
    expect(byId["viewer.flip-last-workspace"]).toBe("Flip to Last Workspace");
  });

  it("reflects a rebind through getEffectiveShortcut with no Rust change (AC-4)", () => {
    useShortcutsStore.setState({
      shortcuts: { "viewer.cycle-workspace-next": "CmdOrCtrl+Shift+G" },
    });
    const entry = buildNavMenuEntries().find((e) => e.id === "viewer.cycle-workspace-next");
    expect(entry?.accelerator).toBe("CmdOrCtrl+Shift+G");
  });
});

describe("the native menu's names", () => {
  beforeEach(() => {
    tiles.on = false;
    resetTileKeysForTests();
    vi.mocked(rebuildMenu).mockClear();
  });

  it("names Cmd+J Toggle Right Pane with the tiles flag off", async () => {
    renderHook(() => useRightPaneMenuSync());
    expect(vi.mocked(rebuildMenu).mock.calls[0][3]).toEqual({
      "viewer.toggle-right-pane": "Toggle Right Pane",
      "viewer.toggle-file-area": "Hide File Area",
    });
    await new Promise((resolve) => setTimeout(resolve));
    expect(rebuildMenu).toHaveBeenCalledTimes(1);
  });

  it("names Cmd+J Toggle Right Bar once the flag reads on, rebuilding the menu", async () => {
    tiles.on = true;
    renderHook(() => useRightPaneMenuSync());
    await waitFor(() => expect(rebuildMenu).toHaveBeenCalledTimes(2));
    expect(vi.mocked(rebuildMenu).mock.calls[1][3]).toEqual({
      "viewer.toggle-right-pane": "Toggle Right Bar",
      "viewer.toggle-file-area": "Hide File Area",
    });
    expect(buildMenuLabels()).toEqual({
      "viewer.toggle-right-pane": "Toggle Right Bar",
      "viewer.toggle-file-area": "Hide File Area",
    });
  });

  it("names ⌥⌘B Show File Area while the area is hidden", () => {
    const area = useViewerStore.getState().fileArea;
    useViewerStore.setState({ fileArea: { ...area, tabs: ["a"], active: "a", hidden: true } });
    expect(buildMenuLabels()["viewer.toggle-file-area"]).toBe("Show File Area");
    useViewerStore.setState({ fileArea: area });
  });

  it("drops the Panels submenu once the flag reads on: the pinned edge takes the pane's place", async () => {
    usePanelRegistry.setState({
      panels: { p1: { id: "p1", title: "Panel One", icon: Workflow, render: () => null } },
    });
    tiles.on = true;
    renderHook(() => useRightPaneMenuSync());
    await waitFor(() => expect(rebuildMenu).toHaveBeenCalledTimes(2));
    expect(vi.mocked(rebuildMenu).mock.calls[1][1]).toEqual([]);
    expect(buildPanelMenuEntries()).toEqual([]);
  });
});

describe("the Go menu's team entry with tiles on", () => {
  beforeEach(() => {
    tiles.on = false;
    resetTileKeysForTests();
    vi.mocked(rebuildMenu).mockClear();
  });

  const teams = SHORTCUT_ACTIONS.find((a) => a.id === "nav.open-teams");
  /** The Go menu ids the `call`th rebuild pushed. */
  const navIds = (call: number) =>
    (vi.mocked(rebuildMenu).mock.calls[call]?.[2] ?? []).map((e) => e.id);

  it("keeps Go ▸ Teams and its chord with the tiles flag off", async () => {
    renderHook(() => useRightPaneMenuSync());
    await new Promise((resolve) => setTimeout(resolve));
    expect(navIds(0)).toContain("nav.open-teams");
    expect(teams?.available?.()).toBe(true);
  });

  it("leaves Go ▸ Teams out once the flag reads on, and ⌘⌥T does nothing", async () => {
    tiles.on = true;
    renderHook(() => useRightPaneMenuSync());
    await waitFor(() => expect(rebuildMenu).toHaveBeenCalledTimes(2));
    expect(navIds(1)).not.toContain("nav.open-teams");
    expect(buildNavMenuEntries().map((e) => e.id)).not.toContain("nav.open-teams");
    expect(teams?.available?.()).toBe(false);
  });
});

describe("the View menu under the right slot", () => {
  beforeEach(() => {
    tiles.on = false;
    resetTileKeysForTests();
    vi.mocked(rebuildMenu).mockClear();
  });
  afterEach(() => {
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  });

  /** The ids the `call`th rebuild said are gone. */
  const hiddenIds = (call: number) => vi.mocked(rebuildMenu).mock.calls[call]?.[4] ?? [];
  const GONE = ["viewer.toggle-right-pane", "viewer.toggle-pane-full-screen"];

  it("hides nothing with the right slot off", () => {
    renderHook(() => useRightPaneMenuSync());
    for (const id of GONE) expect(hiddenIds(0)).not.toContain(id);
  });

  it("leaves Toggle Pane Full Screen out once the right slot is on, and back when it is off; ⌘J stays as the right area's toggle", async () => {
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    renderHook(() => useRightPaneMenuSync());
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
    await waitFor(() => expect(hiddenIds(1)).toContain("viewer.toggle-pane-full-screen"));
    expect(hiddenIds(1)).not.toContain("viewer.toggle-right-pane");
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    await waitFor(() => expect(rebuildMenu).toHaveBeenCalledTimes(3));
    for (const id of GONE) expect(hiddenIds(2)).not.toContain(id);
  });

  it("leaves Arrange and Even sizes out while the right slot has focus, and back when it leaves", async () => {
    const ARRANGE = ["viewer.cycle-foreground-layout", "viewer.even-out-tiles"];
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
    renderHook(() => useRightPaneMenuSync());
    for (const id of ARRANGE) expect(hiddenIds(0)).not.toContain(id);
    act(() => useSlotAreas.setState({ focused: "right" }));
    await waitFor(() => expect(hiddenIds(1)).toEqual(expect.arrayContaining(ARRANGE)));
    act(() => useSlotAreas.setState({ focused: null }));
    await waitFor(() => expect(rebuildMenu).toHaveBeenCalledTimes(3));
    for (const id of ARRANGE) expect(hiddenIds(2)).not.toContain(id);
    // Nothing it leaves out flips: no rebuild.
    act(() => useSlotAreas.setState({ focused: "bottom" }));
    act(() => useSlotAreas.setState({ focused: null, bindings: {} }));
    expect(rebuildMenu).toHaveBeenCalledTimes(3);
  });
});

describe("handlePanelMenuAction", () => {
  it("returns false for a non-panel menu id (falls back to shortcut registry)", () => {
    expect(handlePanelMenuAction("viewer.toggle-terminal")).toBe(false);
  });

  it("unchecking a present panel removes it from the layout", () => {
    expect(handlePanelMenuAction("panel:p1")).toBe(true);
    expect(findPanelLocation(useViewerStore.getState().rightPaneLayout, "p1")).toBeNull();
  });

  it("checking an absent panel adds it as the top section and opens the pane", () => {
    expect(handlePanelMenuAction("panel:agent")).toBe(true);
    const layout = useViewerStore.getState().rightPaneLayout;
    expect(layout.sections[0].group.panelIds).toEqual(["agent"]);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
  });
});
