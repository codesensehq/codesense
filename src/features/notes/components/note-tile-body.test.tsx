// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetNoteTiles, takeNoteHandoff } from "../lib/note-tile-handoff";
import { NoteTileBody, noteIdOfTileKey } from "./note-tile-body";

type Meta = { id: string; title: string; updatedAt?: number };
type NotesState = {
  notes: Meta[];
  activeNoteId: string | null;
  notesLoadedScope: { orgSlug: string } | null;
  noteSavedAt: number | null;
  setActiveNote: (id: string) => Promise<void>;
};

const m = vi.hoisted(() => ({
  bodies: {} as Record<string, string>,
  openKeyInTiles: vi.fn(),
  closeKeyInTiles: vi.fn(),
  toast: vi.fn(),
  setActiveNote: vi.fn(),
}));

vi.mock("@/shared/stores/viewer-store", async () => {
  const { create } = await import("zustand");
  return {
    useViewerStore: create<NotesState>(() => ({
      notes: [],
      activeNoteId: null,
      notesLoadedScope: null,
      noteSavedAt: null,
      setActiveNote: m.setActiveNote,
    })),
  };
});
vi.mock("@/tauri/commands", () => ({
  readNote: (_scope: unknown, id: string) => Promise.resolve({ content: m.bodies[id] ?? "" }),
}));
vi.mock("@/shared/lib/notes-scope", () => ({ currentNotesScope: () => ({ orgSlug: "o" }) }));
vi.mock("@/shared/hooks/use-active-workspace-context", () => ({
  useActiveWorkspaceContext: () => ({ teamKey: "team" }),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  openKeyInTiles: m.openKeyInTiles,
  closeKeyInTiles: m.closeKeyInTiles,
}));
vi.mock("sonner", () => ({ toast: m.toast }));
vi.mock("@/features/viewer/components/scratch-note-panel", () => ({
  ScratchNotePanel: () => <div data-testid="note-editor" />,
}));
vi.mock("@/features/shell/right-pane/builtin-panels", () => ({
  ScratchSlotBody: ({ panelId }: { panelId: string }) => <div data-testid="scratch-slot">{panelId}</div>,
}));
vi.mock("@/features/git-sync/components/rendered-markdown", () => ({
  RenderedMarkdown: ({ text }: { text: string }) => <div data-testid="rendered">{text}</div>,
}));

const { useViewerStore } = await import("@/shared/stores/viewer-store");
const store = useViewerStore as unknown as {
  setState: (s: Partial<NotesState>) => void;
  getState: () => NotesState;
};

beforeEach(() => {
  m.bodies = { a: "alpha body", b: "beta body" };
  m.setActiveNote.mockImplementation(async (id: string) => store.setState({ activeNoteId: id }));
  store.setState({
    notes: [
      { id: "a", title: "Alpha" },
      { id: "b", title: "Beta" },
    ],
    activeNoteId: null,
    notesLoadedScope: { orgSlug: "o" },
    noteSavedAt: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
  resetNoteTiles();
});

describe("noteIdOfTileKey", () => {
  it("names a note's own tab, and nothing for the older scratch tile", () => {
    expect(noteIdOfTileKey("notes:abc")).toBe("abc");
    expect(noteIdOfTileKey("notes:scratch")).toBeNull();
    expect(noteIdOfTileKey("inbox:o")).toBeNull();
  });
});

describe("NoteTileBody", () => {
  it("keeps the older notes:scratch tile on the shared panel", () => {
    render(<NoteTileBody tileKey="notes:scratch" />);
    expect(screen.getByTestId("scratch-slot").textContent).toBe("tile:notes:scratch");
  });

  it("a lone note tab becomes the note being edited", async () => {
    render(<NoteTileBody tileKey="notes:a" />);
    expect(m.setActiveNote).toHaveBeenCalledWith("a");
    expect(await screen.findByTestId("note-editor")).toBeTruthy();
  });

  it("two note tabs side by side: one edits, the other shows its own file", async () => {
    store.setState({ activeNoteId: "a" });
    render(
      <>
        <NoteTileBody tileKey="notes:a" />
        <NoteTileBody tileKey="notes:b" />
      </>,
    );
    expect(screen.getByTestId("note-editor")).toBeTruthy();
    expect((await screen.findByTestId("rendered")).textContent).toBe("beta body");
    // The shown note keeps editing: the second tab never takes it over by mounting.
    expect(m.setActiveNote).not.toHaveBeenCalled();
  });

  it("a click on a viewer makes it the editor, and the first key typed lands in it", async () => {
    store.setState({ activeNoteId: "a" });
    render(
      <>
        <NoteTileBody tileKey="notes:a" />
        <NoteTileBody tileKey="notes:b" />
      </>,
    );
    const viewer = await screen.findByRole("document", { name: "Beta, click to edit" });
    // The switch is slow: the key comes before the editor exists.
    let finish = () => {};
    m.setActiveNote.mockImplementationOnce(
      (id: string) =>
        new Promise<void>((done) => {
          finish = () => {
            store.setState({ activeNoteId: id });
            done();
          };
        }),
    );
    fireEvent.pointerDown(viewer);
    fireEvent.keyDown(viewer, { key: "x" });
    expect(m.setActiveNote).toHaveBeenCalledWith("b");
    await act(async () => finish());
    // Beta edits now (Alpha shows its file), and its editor is handed the key.
    expect(screen.getAllByTestId("note-editor")).toHaveLength(1);
    expect(await screen.findByRole("document", { name: "Alpha, click to edit" })).toBeTruthy();
    expect(takeNoteHandoff("b")).toBe("x");
  });

  it("a viewer shows a change saved to its file", async () => {
    store.setState({ activeNoteId: "a" });
    render(
      <>
        <NoteTileBody tileKey="notes:a" />
        <NoteTileBody tileKey="notes:b" />
      </>,
    );
    expect((await screen.findByTestId("rendered")).textContent).toBe("beta body");
    m.bodies.b = "beta, changed";
    act(() =>
      store.setState({ notes: [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta", updatedAt: 2 }] }),
    );
    await waitFor(() => expect(screen.getByTestId("rendered").textContent).toBe("beta, changed"));
  });

  it("the editor moving to a note no tile shows opens that note as its own tab", () => {
    store.setState({ activeNoteId: "a" });
    render(
      <>
        <NoteTileBody tileKey="notes:a" />
        <NoteTileBody tileKey="notes:b" />
      </>,
    );
    act(() => store.setState({ activeNoteId: "c" }));
    expect(m.openKeyInTiles).toHaveBeenCalledWith("team", "notes:c");
    m.openKeyInTiles.mockClear();
    // A note a tile already shows just edits there.
    act(() => store.setState({ activeNoteId: "b" }));
    expect(m.openKeyInTiles).not.toHaveBeenCalled();
  });

  it("closes the tab of a note deleted elsewhere, with a status line", () => {
    store.setState({ activeNoteId: "b" });
    render(<NoteTileBody tileKey="notes:a" />);
    act(() => store.setState({ notes: [{ id: "b", title: "Beta" }] }));
    expect(m.closeKeyInTiles).toHaveBeenCalledWith("team", "notes:a");
    expect(m.toast).toHaveBeenCalledWith("That note was deleted, so its tab closed.");
  });

  it("doesn't close the tab of a note too new to be listed yet", () => {
    store.setState({ activeNoteId: "a" });
    render(<NoteTileBody tileKey="notes:new" />);
    expect(m.closeKeyInTiles).not.toHaveBeenCalled();
  });
});
