// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NoteMeta } from "@/tauri/commands";

import { followOlderNotesTile, noteTheOlderTileShowed } from "./notes-tile-migration";

type State = {
  notes: NoteMeta[];
  notesLoadedScope: { orgSlug: string } | null;
  createNote: () => Promise<string>;
};

const m = vi.hoisted(() => ({
  tiles: true,
  restored: Promise.resolve(),
  uiState: {} as Record<string, unknown>,
  follow: vi.fn(),
  createNote: vi.fn(),
}));

vi.mock("@/shared/stores/viewer-store", async () => {
  const { create } = await import("zustand");
  return {
    useViewerStore: create<State>(() => ({
      notes: [],
      notesLoadedScope: null,
      createNote: m.createNote,
    })),
    whenTileLayoutsRestored: () => m.restored,
  };
});
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => m.tiles }));
vi.mock("@/features/dashboard/lib/shared-ui-state", () => ({
  readSharedUiState: async () => m.uiState,
}));
vi.mock("@/tauri/commands", () => ({ notesTileFollow: m.follow }));
vi.mock("@/shared/lib/logger", () => ({ logger: { error: vi.fn() } }));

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
  m.tiles = true;
  m.restored = Promise.resolve();
  m.uiState = {};
  m.follow.mockResolvedValue(1);
  m.createNote.mockResolvedValue("fresh");
  store.setState({
    notes: [note("aa", 5, 10), note("bb", 20), note("cc", 1, 30)],
    notesLoadedScope: { orgSlug: "acme" },
  });
});

afterEach(() => vi.clearAllMocks());

describe("noteTheOlderTileShowed", () => {
  it("is the note the tile recorded, while that note exists", () => {
    expect(noteTheOlderTileShowed([note("aa", 1), note("bb", 2)], "aa")).toBe("aa");
  });

  it("is otherwise the most recently changed note", () => {
    const notes = [note("aa", 5, 10), note("bb", 20), note("cc", 1, 30)];
    expect(noteTheOlderTileShowed(notes, "gone")).toBe("cc");
    expect(noteTheOlderTileShowed(notes, undefined)).toBe("cc");
  });

  it("is none without notes", () => {
    expect(noteTheOlderTileShowed([], "aa")).toBeNull();
  });
});

describe("followOlderNotesTile", () => {
  it("rewrites the org's older Notes tile to the note it recorded", async () => {
    m.uiState = { noteId: "bb" };
    expect(await followOlderNotesTile("acme")).toBe(1);
    expect(m.follow).toHaveBeenCalledWith("acme", "bb");
    expect(m.createNote).not.toHaveBeenCalled();
  });

  it("uses the most recently changed note when the tile recorded none", async () => {
    await followOlderNotesTile("acme");
    expect(m.follow).toHaveBeenCalledWith("acme", "cc");
  });

  it("makes an empty note for it when there are no notes", async () => {
    store.setState({ notes: [] });
    await followOlderNotesTile("acme");
    expect(m.createNote).toHaveBeenCalledTimes(1);
    expect(m.follow).toHaveBeenCalledWith("acme", "fresh");
  });

  it("waits for the launch's tile layouts and the org's notes before it reads", async () => {
    let restore = () => {};
    m.restored = new Promise<void>((done) => (restore = done));
    store.setState({ notesLoadedScope: null });
    const run = followOlderNotesTile("acme");
    await Promise.resolve();
    expect(m.follow).not.toHaveBeenCalled();
    restore();
    await new Promise((r) => setTimeout(r, 0));
    expect(m.follow).not.toHaveBeenCalled();
    store.setState({ notesLoadedScope: { orgSlug: "acme" } });
    await run;
    expect(m.follow).toHaveBeenCalledWith("acme", "cc");
  });

  it("does nothing with the tiles flag off", async () => {
    m.tiles = false;
    expect(await followOlderNotesTile("acme")).toBe(0);
    expect(m.follow).not.toHaveBeenCalled();
  });

  it("is safe to run at every launch: a run with nothing to rewrite writes nothing", async () => {
    m.follow.mockResolvedValue(0);
    expect(await followOlderNotesTile("acme")).toBe(0);
    expect(await followOlderNotesTile("acme")).toBe(0);
    // Only references move: the migration never creates, reads or writes a note when notes exist.
    expect(m.createNote).not.toHaveBeenCalled();
  });

  it("a failed rewrite is logged, not thrown", async () => {
    m.follow.mockRejectedValue(new Error("busy"));
    expect(await followOlderNotesTile("acme")).toBe(0);
  });
});
