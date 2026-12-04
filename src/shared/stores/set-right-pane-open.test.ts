// SPDX-License-Identifier: MIT
/**
 * `rightPaneOpen` has one writer, `setRightPaneOpen(open, opts)`: the store's toggle, the pinned
 * edge's `setBarOpen` and a panel reveal all go through it, with the right slot on and off. (The
 * MCP path is in `use-mcp-actions.test.tsx`.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  saveScratchNote: vi.fn().mockResolvedValue(undefined),
  loadScratchNote: vi.fn().mockResolvedValue(""),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));

import { setBarOpen } from "@/features/shell/lib/pinned-edge-store";

import { useViewerStore } from "./viewer-store";

const original = useViewerStore.getState().setRightPaneOpen;
const writer = vi.fn(original);

beforeEach(() => {
  writer.mockClear();
  useViewerStore.setState({ rightPaneOpen: false, setRightPaneOpen: writer });
});

afterEach(() => {
  useViewerStore.setState({ setRightPaneOpen: original });
  useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
});

function rightSlotOn() {
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
  useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
}

describe("setRightPaneOpen", () => {
  it("writes the flag and does nothing when it already holds", () => {
    original(true);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    const before = useViewerStore.getState();
    original(true);
    expect(useViewerStore.getState()).toBe(before);
  });

  it("loads the notes on an open only when asked", () => {
    const loadNotes = vi.fn(async () => {});
    useViewerStore.setState({ loadNotes, scratchNoteLoadStatus: "error", scratchNoteContent: "" });
    original(true);
    expect(loadNotes).not.toHaveBeenCalled();
    original(false);
    original(true, { loadNotes: true });
    expect(loadNotes).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ["off", () => {}],
  ["on", rightSlotOn],
])("every writer goes through it, right slot %s", (_name, setUp) => {
  beforeEach(() => setUp());

  it("toggleRightPane", () => {
    useViewerStore.getState().toggleRightPane();
    expect(writer).toHaveBeenCalledTimes(1);
    expect(writer.mock.calls[0][0]).toBe(true);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    useViewerStore.getState().toggleRightPane();
    expect(writer.mock.calls[1][0]).toBe(false);
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });

  it("the pinned edge's setBarOpen", () => {
    setBarOpen(true);
    expect(writer).toHaveBeenCalledWith(true);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
  });
});

it("under the right slot the toggle leaves the notes alone", () => {
  rightSlotOn();
  const loadNotes = vi.fn(async () => {});
  useViewerStore.setState({ loadNotes, scratchNoteLoadStatus: "error", scratchNoteContent: "" });
  useViewerStore.getState().toggleRightPane();
  expect(writer).toHaveBeenCalledWith(true);
  expect(loadNotes).not.toHaveBeenCalled();
});
