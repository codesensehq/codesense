// SPDX-License-Identifier: MIT
/**
 * A file tab's Related ▸: a submenu of its ⋯ and right-click menu with the viewer chip's rows,
 * Relate a file…, the doc's supporting docs, the notes that link it and New note about this.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { resetTileFilePanelsForTests, useTileFilePanel } from "../lib/tile-file-panels";

const STORY = "/orgs/acme/core/content/epic-a/login.md";
const CONTENT = "/orgs/acme/core/content";
const DIAGRAM = "/orgs/acme/core/content/epic-a/diagram.md";

const tree = vi.hoisted(() => ({ value: {} as object | null }));
vi.mock("../lib/team-surface-store", () => ({ useTeamTree: () => tree.value }));
vi.mock("@/shared/lib/pipeline-graph/derived-tree-to-react-flow", () => ({
  derivedTreeToReactFlow: () => ({
    nodes: [
      {
        id: "login",
        type: "story",
        data: {
          storyId: "login",
          storyFile: "/orgs/acme/core/content/epic-a/login.md",
          resolvedSupportingDocs: [
            {
              fileName: "diagram.md",
              filePath: "/orgs/acme/core/content/epic-a/diagram.md",
              documentType: "doc",
            },
          ],
        },
      },
    ],
    edges: [],
  }),
}));
const notes = vi.hoisted(() => ({ list: [] as { id: string; title: string }[] }));
vi.mock("./use-doc-backlinks", () => ({
  useDocBacklinks: () => ({ backlinks: notes.list, loading: false }),
}));
const relate = vi.hoisted(() => ({ unrelateDoc: vi.fn(async () => {}) }));
vi.mock("@/features/dashboard/lib/relate-doc", () => ({
  relateDoc: vi.fn(async () => {}),
  unrelateDoc: relate.unrelateDoc,
}));
const open = vi.hoisted(() => ({ openFileInTiles: vi.fn((_t: string, _p: string) => true) }));
vi.mock("../lib/tile-key-actions", () => ({ openFileInTiles: open.openFileInTiles }));
const reveal = vi.hoisted(() => ({ revealSlot: vi.fn() }));
vi.mock("@/features/shell/slots/reveal-slot", () => ({ revealSlot: reveal.revealSlot }));

import { FileRelatedMenu } from "./file-related-menu";

const FILE = { filePath: STORY, teamContentPath: CONTENT, teamKey: "acme:core", private: false };
const KEY = "doc:acme:core/epic-a/login.md";

let createNote: ReturnType<typeof vi.fn>;
let setActiveNote: ReturnType<typeof vi.fn>;
let openFile: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetTileFilePanelsForTests();
  tree.value = {};
  notes.list = [];
  open.openFileInTiles.mockReset().mockReturnValue(true);
  relate.unrelateDoc.mockClear();
  reveal.revealSlot.mockClear();
  createNote = vi.fn(async () => "new-1");
  setActiveNote = vi.fn(async () => {});
  openFile = vi.fn();
  useViewerStore.setState({ createNote, setActiveNote, openFile } as never);
});

function RelatePanel() {
  return <output data-testid="relate">{String(useTileFilePanel(KEY, "relate"))}</output>;
}

async function openRelated() {
  render(
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">More</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <FileRelatedMenu tileKey={KEY} file={FILE} />
        </DropdownMenuContent>
      </DropdownMenu>
      <RelatePanel />
    </>,
  );
  fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), {
    button: 0,
    ctrlKey: false,
  });
  const trigger = await screen.findByRole("menuitem", { name: /^Related/ });
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  await screen.findByText("New note about this");
  return trigger;
}

describe("a file tab's Related ▸", () => {
  it("is a submenu", async () => {
    const trigger = await openRelated();
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  });

  it("names its supporting docs' count", async () => {
    const trigger = await openRelated();
    expect(trigger.getAttribute("aria-label")).toBe("Related documents and notes, 1");
  });

  it("lists Relate a file…, the supporting docs, the notes and New note about this", async () => {
    notes.list = [{ id: "n1", title: "Review notes" }];
    await openRelated();
    const labels = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent)
      .filter((label) => !label?.startsWith("Related"));
    expect(labels).toEqual(["Relate a file…", "diagram.md", "Review notes", "New note about this"]);
  });

  it("opens a supporting doc in tiles", async () => {
    await openRelated();
    fireEvent.click(screen.getByRole("menuitem", { name: "diagram.md" }));
    expect(open.openFileInTiles).toHaveBeenCalledWith("acme:core", DIAGRAM);
    expect(openFile).not.toHaveBeenCalled();
  });

  it("opens a supporting doc the tiles don't take in the viewer, as today", async () => {
    open.openFileInTiles.mockReturnValue(false);
    await openRelated();
    fireEvent.click(screen.getByRole("menuitem", { name: "diagram.md" }));
    expect(open.openFileInTiles).toHaveBeenCalledWith("acme:core", DIAGRAM);
    expect(openFile).toHaveBeenCalledWith("acme:core", "", DIAGRAM);
  });

  it("unlinks a supporting doc", async () => {
    await openRelated();
    fireEvent.click(screen.getByRole("button", { name: "Unlink diagram.md" }));
    expect(relate.unrelateDoc).toHaveBeenCalledWith(STORY, DIAGRAM);
    expect(open.openFileInTiles).not.toHaveBeenCalled();
  });

  it("opens the tile's relate picker, which outlives the menu", async () => {
    await openRelated();
    fireEvent.click(screen.getByRole("menuitem", { name: "Relate a file…" }));
    expect(screen.getByTestId("relate").textContent).toBe("true");
  });

  it("says when no note links the doc", async () => {
    await openRelated();
    expect(screen.getByText("No notes link this doc yet.")).toBeTruthy();
  });

  it("opens a linking note in the notes pane", async () => {
    notes.list = [{ id: "n1", title: "Review notes" }];
    await openRelated();
    fireEvent.click(screen.getByRole("menuitem", { name: "Review notes" }));
    expect(reveal.revealSlot).toHaveBeenCalledWith("right-pane", {
      surface: "notes",
      intent: { noteId: "n1" },
    });
    expect(setActiveNote).toHaveBeenCalledWith("n1");
  });

  it("makes a new note linked back to the doc", async () => {
    await openRelated();
    fireEvent.click(screen.getByRole("menuitem", { name: "New note about this" }));
    await waitFor(() => expect(createNote).toHaveBeenCalled());
    expect(createNote.mock.calls[0][0]).toBe("Note about login.md");
    expect(createNote.mock.calls[0][1]).toContain("cs:");
  });

  it("has no supporting docs before its team's tree is known, and keeps the notes", async () => {
    tree.value = null;
    await openRelated();
    expect(screen.queryByRole("menuitem", { name: "diagram.md" })).toBeNull();
    expect(screen.getByText("No notes link this doc yet.")).toBeTruthy();
  });
});
