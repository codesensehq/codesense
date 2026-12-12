// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useViewerStore } from "./viewer-store";

/** The backend side of a save: the body on disk, and whether the next write is refused. */
const disk = vi.hoisted(() => ({ body: "", refuse: false }));

vi.mock("@/tauri/commands", () => ({
  listNotes: vi.fn(async () => [{ id: "n1", title: "Plan", pinned: false, lastOpenedAt: 1 }]),
  readNote: vi.fn(async () => ({
    id: "n1",
    title: "Plan",
    pinned: false,
    lastOpenedAt: 1,
    content: disk.body,
  })),
  writeNote: vi.fn(async (_scope: unknown, _id: string, content: string) => {
    if (disk.refuse) throw new Error("disk is full");
    disk.body = content;
    return disk.body;
  }),
  createNote: vi.fn(),
  updateNoteMeta: vi.fn(async () => ({ id: "n1", title: "Plan", pinned: false, lastOpenedAt: 1 })),
  deleteNote: vi.fn(async () => []),
  saveAppState: vi.fn(async () => undefined),
  loadAppState: vi.fn(async () => "{}"),
  pushViewerState: vi.fn(async () => undefined),
}));

const s = () => useViewerStore.getState();

describe("the active note's save state", () => {
  beforeEach(async () => {
    disk.body = "one\n";
    disk.refuse = false;
    useViewerStore.setState({
      notes: [],
      activeNoteId: null,
      scratchNoteContent: "",
      notesLoadedScope: null,
      noteSave: null,
    });
    await s().loadNotes();
  });

  it("is unsaved from the first keystroke, and clear once the save lands", async () => {
    expect(s().noteSave).toBeNull();
    s().setScratchNoteContent("one\ntwo\n");
    expect(s().noteSave).toEqual({ id: "n1", state: "unsaved" });
    await s().flushNotes();
    expect(disk.body).toBe("one\ntwo\n");
    expect(s().noteSave).toBeNull();
  });

  it("is failed when the save is refused, keeping the text, and retrying lands it", async () => {
    disk.refuse = true;
    s().setScratchNoteContent("one\ntwo\n");
    await s().flushNotes();
    expect(s().noteSave).toEqual({ id: "n1", state: "failed" });
    expect(s().scratchNoteContent).toBe("one\ntwo\n");

    await s().retryNoteSave();
    expect(s().noteSave).toEqual({ id: "n1", state: "failed" });

    disk.refuse = false;
    await s().retryNoteSave();
    expect(disk.body).toBe("one\ntwo\n");
    expect(s().noteSave).toBeNull();
  });

  it("stays unsaved when the person typed again while a save was in flight", async () => {
    s().setScratchNoteContent("one\ntwo\n");
    const flush = s().flushNotes();
    s().setScratchNoteContent("one\ntwo\nthree\n");
    await flush;
    expect(s().noteSave).toEqual({ id: "n1", state: "unsaved" });
    await s().flushNotes();
    expect(s().noteSave).toBeNull();
  });
});
