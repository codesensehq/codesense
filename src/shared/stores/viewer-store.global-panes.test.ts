// SPDX-License-Identifier: MIT
import "@/test/prefs-state-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A global pane comes back exactly as it was when the app closed: Hidden, Shown or Full screen,
// with its mode and size. The bottom's state is the saved CLI chrome (`cliChrome`), the right's the
// saved `rightPaneOpen` and `settings.panels`; this saves and loads them as a restart does.

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  listNotes: vi.fn().mockResolvedValue([]),
  detectTools: vi.fn().mockResolvedValue({
    terminals: [],
    editors: [],
    default_terminal: "",
    default_editor: "",
  }),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));

import {
  globalPaneState,
  toggleGlobalPane,
  toggleGlobalPaneFullscreen,
} from "@/features/shell/lib/global-panes";
import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { getPanelMode, setPanelMode, setPanelSize } from "./panel-behaviour";
import * as commands from "@/tauri/commands";
import { useViewerStore } from "./viewer-store";

const saveAppStateMock = commands.saveAppState as ReturnType<typeof vi.fn>;
const loadAppStateMock = commands.loadAppState as ReturnType<typeof vi.fn>;
const viewer = () => useViewerStore.getState();

/** What `persistState` writes. */
async function persistedPayload(): Promise<string> {
  let captured: string | null = null;
  saveAppStateMock.mockImplementation(async (payload: string) => {
    captured = payload;
  });
  viewer().persistState();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(captured).not.toBeNull();
  return captured!;
}

/** The app as a restart finds it: state defaults, then the saved state loaded. */
async function restart(payload: string) {
  useViewerStore.setState({
    stateLoaded: true,
    layoutMode: null,
    terminalVisible: false,
    lastTerminalMode: "shared",
    terminalSplitRatio: 0.55,
    rightPaneOpen: false,
    rightPaneRatio: 0.3,
    settings: { ...viewer().settings, panels: undefined },
  });
  loadAppStateMock.mockResolvedValue(payload);
  await viewer().loadPersistedState();
}

const snapshot = () => ({
  bottom: globalPaneState("bottom"),
  right: globalPaneState("right"),
  bottomMode: getPanelMode("bottom"),
  rightMode: getPanelMode("right"),
  bottomSize: viewer().terminalSplitRatio,
  rightSize: viewer().rightPaneRatio,
});

beforeEach(() => {
  saveAppStateMock.mockReset().mockResolvedValue(undefined);
  loadAppStateMock.mockReset();
  useViewerStore.setState({
    stateLoaded: true,
    layoutMode: "shared",
    terminalVisible: true,
    lastTerminalMode: "shared",
    terminalSplitRatio: 0.55,
    rightPaneOpen: true,
    rightPaneRatio: 0.33,
    settings: { ...viewer().settings, panels: undefined },
  });
  viewer().applyLayout({ kind: "bottomSlot", on: true });
  viewer().applyLayout({ kind: "rightSlot", on: true });
  useSlotAreas.setState({ bindings: { right: "ws" as never }, focused: null });
});

describe("a restart", () => {
  it("brings back the bottom full screen with the right hidden, with modes and sizes", async () => {
    setPanelMode("bottom", "over");
    setPanelMode("right", "push");
    viewer().setTerminalSplitRatio(0.4);
    setPanelSize("right", 0.35);
    toggleGlobalPane("right", "acme:default");
    toggleGlobalPaneFullscreen("bottom");
    const before = snapshot();
    expect(before).toMatchObject({ bottom: "fullscreen", right: "hidden" });

    const payload = await persistedPayload();
    await restart(payload);
    expect(snapshot()).toEqual(before);
  });

  it("brings back the right full screen with the bottom shown", async () => {
    setPanelMode("bottom", "push");
    setPanelMode("right", "over");
    viewer().setTerminalSplitRatio(0.6);
    setPanelSize("right", 0.5);
    toggleGlobalPaneFullscreen("right");
    const before = snapshot();
    expect(before).toMatchObject({ bottom: "shown", right: "fullscreen" });

    const payload = await persistedPayload();
    await restart(payload);
    expect(snapshot()).toEqual(before);
  });

  it("brings back both hidden, and both shown", async () => {
    for (const hide of [true, false]) {
      useViewerStore.setState({ layoutMode: "shared", terminalVisible: true, rightPaneOpen: true });
      if (hide) {
        toggleGlobalPane("bottom", "acme:default");
        toggleGlobalPane("right", "acme:default");
      }
      const before = snapshot();
      expect(before).toMatchObject({ bottom: hide ? "hidden" : "shown" });
      await restart(await persistedPayload());
      expect(snapshot()).toEqual(before);
    }
  });

  it("keeps a full screen's saved size, so back after a restart returns to it", async () => {
    viewer().setTerminalSplitRatio(0.4);
    toggleGlobalPaneFullscreen("bottom");
    await restart(await persistedPayload());
    expect(globalPaneState("bottom")).toBe("fullscreen");
    toggleGlobalPaneFullscreen("bottom");
    expect(globalPaneState("bottom")).toBe("shown");
    expect(viewer().terminalSplitRatio).toBe(0.4);
  });
});
