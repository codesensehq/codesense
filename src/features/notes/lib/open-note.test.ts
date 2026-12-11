// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NoteMeta } from "@/tauri/commands";

import { noteTileKey, noteToShowIn, openNewNote, openNoteTile } from "./open-note";

type State = {
  notes: NoteMeta[];
  activeNoteId: string | null;
  createNote: () => Promise<string>;
  setActiveNote: (id: string) => Promise<void>;
  requestHeadingJump: (slug: string) => void;
};

const m = vi.hoisted(() => ({
  openKeyInTiles: vi.fn(() => true),
  openKeyAsNewTile: vi.fn((): string | null => "new-cell"),
  createNote: vi.fn(),
  setActiveNote: vi.fn(),
  requestHeadingJump: vi.fn(),
}));

vi.mock("@/shared/stores/viewer-store", async () => {
  const { create } = await import("zustand");
  return {
    useViewerStore: create<State>(() => ({
      notes: [],
      activeNoteId: null,
      createNote: m.createNote,
      setActiveNote: m.setActiveNote,
      requestHeadingJump: m.requestHeadingJump,
    })),
  };
});
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  openKeyInTiles: m.openKeyInTiles,
  openKeyAsNewTile: m.openKeyAsNewTile,
}));

const { useViewerStore } = await import("@/shared/stores/viewer-store");
const store = useViewerStore as unknown as { setState: (s: Partial<State>) => void };

const note = (id: string, lastOpenedAt: number, updatedAt?: number): NoteMeta => ({
  id,
  title: id,
  pinned: false,
  lastOpenedAt,
  ...(updatedAt === undefined ? {} : { updatedAt }),
});

beforeEach(() => {
  m.createNote.mockResolvedValue("fresh");
  m.setActiveNote.mockImplementation(async (id: string) => store.setState({ activeNoteId: id }));
  store.setState({ notes: [note("aa", 5, 10), note("bb", 20), note("cc", 1, 30)], activeNoteId: null });
});

afterEach(() => vi.clearAllMocks());

describe("noteToShowIn", () => {
  it("is the active note, else the most recently changed, else none", () => {
    const notes = [note("aa", 5, 10), note("bb", 20), note("cc", 1, 30)];
    expect(noteToShowIn(notes, "aa")).toBe("aa");
    expect(noteToShowIn(notes, "gone")).toBe("cc");
    expect(noteToShowIn(notes, null)).toBe("cc");
    expect(noteToShowIn([], null)).toBeNull();
  });
});

describe("openNoteTile", () => {
  it("opens the note it names as its own tab, as the note being edited", async () => {
    expect(await openNoteTile("team", { id: "bb" })).toBe("notes:bb");
    expect(m.setActiveNote).toHaveBeenCalledWith("bb");
    expect(m.openKeyInTiles).toHaveBeenCalledWith("team", "notes:bb");
  });

  it("names none (or a gone one): the note to show", async () => {
    store.setState({ activeNoteId: "aa" });
    expect(await openNoteTile("team")).toBe("notes:aa");
    expect(await openNoteTile("team", { id: "gone" })).toBe("notes:aa");
    store.setState({ activeNoteId: null });
    expect(await openNoteTile("team")).toBe("notes:cc");
    expect(m.createNote).not.toHaveBeenCalled();
  });

  it("makes a new note when there are none", async () => {
    store.setState({ notes: [] });
    expect(await openNoteTile("team")).toBe("notes:fresh");
    expect(m.createNote).toHaveBeenCalledTimes(1);
  });

  it("jumps to a heading once the note shows", async () => {
    await openNoteTile("team", { id: "aa", heading: "plan" });
    expect(m.requestHeadingJump).toHaveBeenCalledWith("plan");
  });

  it("opens in a new tile when asked, else as a tab", async () => {
    await openNoteTile("team", { id: "aa", newTile: true });
    expect(m.openKeyAsNewTile).toHaveBeenCalledWith("team", "notes:aa");
    expect(m.openKeyInTiles).not.toHaveBeenCalled();
    m.openKeyAsNewTile.mockReturnValueOnce(null);
    await openNoteTile("team", { id: "aa", newTile: true });
    expect(m.openKeyInTiles).toHaveBeenCalledWith("team", "notes:aa");
  });

  it("never opens the older tile that showed whichever note was active", async () => {
    await openNoteTile("team");
    store.setState({ notes: [] });
    await openNoteTile("team");
    for (const [, key] of m.openKeyInTiles.mock.calls as unknown as [string, string][])
      expect(key).not.toBe("notes:scratch");
  });
});

describe("openNewNote", () => {
  it("makes a new note and opens it as its own tab", async () => {
    expect(await openNewNote("team")).toBe("notes:fresh");
    expect(m.createNote).toHaveBeenCalledTimes(1);
    expect(m.openKeyInTiles).toHaveBeenCalledWith("team", noteTileKey("fresh"));
  });

  it("opens nothing when no note could be made", async () => {
    m.createNote.mockResolvedValue("");
    expect(await openNewNote("team")).toBeNull();
    expect(m.openKeyInTiles).not.toHaveBeenCalled();
  });
});
