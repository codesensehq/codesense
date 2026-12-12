// SPDX-License-Identifier: MIT
import "@/test/prefs-state-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The workbench reads `fileArea.split` on every render, so a saved window without the key (an
// install from before the file area) must restore as the empty area, never undefined.

const loadAppStateMock = vi.hoisted(() => vi.fn());
vi.mock("@/tauri/commands", () => ({
  LOCAL_MACHINE_ID: "local",
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: loadAppStateMock,
  listNotes: vi.fn().mockResolvedValue([]),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));

import { EMPTY_FILE_AREA } from "./file-area-state";
import { useViewerStore } from "./viewer-store";

describe("restoring the file area", () => {
  beforeEach(() => {
    useViewerStore.setState({
      fileArea: { tabs: ["x"], active: "x", split: 0.4, side: "right", hidden: false },
    });
  });

  it("restores the empty area when the saved window has no fileArea key", async () => {
    loadAppStateMock.mockResolvedValue(JSON.stringify({ viewer: { schemaVersion: 9 } }));
    await useViewerStore.getState().loadPersistedState();
    expect(useViewerStore.getState().fileArea).toEqual(EMPTY_FILE_AREA);
  });

  it("restores the empty area when the saved fileArea is malformed", async () => {
    loadAppStateMock.mockResolvedValue(
      JSON.stringify({ viewer: { schemaVersion: 9, fileArea: "nope" } }),
    );
    await useViewerStore.getState().loadPersistedState();
    expect(useViewerStore.getState().fileArea).toEqual(EMPTY_FILE_AREA);
  });
});
