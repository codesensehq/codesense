// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useViewerStore } from "@/shared/stores/viewer-store";
import { isTileFileEditing, resetTileFileEditForTests } from "@/features/viewer/lib/tile-file-edit";
import { resetTileDirtyForTests, setTileFileDirty } from "@/features/viewer/lib/tile-dirty-guard";

const { renameContent, siblingNames, closeFileAreaTab, remapItem } = vi.hoisted(() => ({
  renameContent: vi.fn(),
  siblingNames: vi.fn(async () => new Set<string>()),
  closeFileAreaTab: vi.fn(async () => ({ closed: true })),
  remapItem: vi.fn(async () => undefined),
}));

vi.mock("./structural-ops", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./structural-ops")>()),
  renameContent,
}));
vi.mock("./new-doc-create", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./new-doc-create")>()),
  siblingNames,
}));
vi.mock("@/features/shell/file-area/file-area", () => ({ closeFileAreaTab }));
vi.mock("@/shared/windows/remap", () => ({ remapItem }));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  tileKeysOn: () => true,
  fileTileKeyOf: (_team: string, path: string) => `doc:${path}`,
}));

import {
  beginInlineRename,
  commitInlineRename,
  endInlineRename,
  openNewDoc,
  useInlineRename,
} from "./new-doc-flow";

const open = vi.fn();
const PATH = "/c/docs/Untitled.md";

function begin(over: Partial<Parameters<typeof beginInlineRename>[0]> = {}) {
  beginInlineRename({
    teamKey: "acme:default",
    repoPath: "/repo",
    dir: "/c/docs",
    path: PATH,
    startName: "Untitled.md",
    isDir: false,
    open,
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  endInlineRename();
  resetTileFileEditForTests();
  resetTileDirtyForTests();
  siblingNames.mockResolvedValue(new Set(["Untitled.md", "taken.md"]));
  renameContent.mockResolvedValue({ ok: true, newPath: "/c/docs/idea.md" });
  useViewerStore.setState({ fileArea: { ...useViewerStore.getState().fileArea, tabs: [] } });
});

describe("opening a new doc", () => {
  const draw = (path: string) => {
    const el = document.createElement("div");
    el.dataset.viewerPath = path;
    document.body.append(el);
    return el;
  };

  it("a Markdown doc turns the file area's edit mode on once its body is drawn", async () => {
    openNewDoc("acme:default", PATH, open);
    expect(open).toHaveBeenCalledWith(PATH);
    // Not before the body shows: its first cleanup would drop it.
    expect(isTileFileEditing(`doc:${PATH}`, "area")).toBe(false);
    const el = draw(PATH);
    await vi.waitFor(() => expect(isTileFileEditing(`doc:${PATH}`, "area")).toBe(true));
    expect(isTileFileEditing(`doc:${PATH}`, "tiles")).toBe(false);
    el.remove();
  });

  it("a drawing needs no edit mode", async () => {
    const drawing = "/c/docs/Untitled drawing.excalidraw";
    const el = draw(drawing);
    openNewDoc("acme:default", drawing, open);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(isTileFileEditing(`doc:${drawing}`, "area")).toBe(false);
    el.remove();
  });
});

describe("commitInlineRename", () => {
  it("keeps the starting name without renaming", async () => {
    begin();
    await commitInlineRename("Untitled.md", "key");
    expect(renameContent).not.toHaveBeenCalled();
    expect(useInlineRename.getState().current).toBeNull();
  });

  it("renames to the typed name and ends the field", async () => {
    begin();
    await commitInlineRename("  idea.md ", "key");
    expect(renameContent).toHaveBeenCalledWith(PATH, "idea.md");
    expect(useInlineRename.getState().current).toBeNull();
    expect(remapItem).toHaveBeenCalledWith("acme:default", PATH, "/c/docs/idea.md");
  });

  it("a doc open in the file area closes at the old path and opens again at the new one, editing", async () => {
    useViewerStore.setState({
      fileArea: { ...useViewerStore.getState().fileArea, tabs: [`doc:${PATH}`] },
    });
    begin();
    await commitInlineRename("idea.md", "key");
    expect(closeFileAreaTab).toHaveBeenCalledWith(`doc:${PATH}`);
    expect(open).toHaveBeenCalledWith("/c/docs/idea.md");
    const el = document.createElement("div");
    el.dataset.viewerPath = "/c/docs/idea.md";
    document.body.append(el);
    await vi.waitFor(() => expect(isTileFileEditing("doc:/c/docs/idea.md", "area")).toBe(true));
    el.remove();
  });

  it("a taken name shows the error, keeps the field open and never renames", async () => {
    begin();
    await commitInlineRename("taken.md", "blur");
    expect(renameContent).not.toHaveBeenCalled();
    expect(useInlineRename.getState().current?.error).toBe(
      "A file named “taken.md” already exists here",
    );
  });

  it("a name with a slash or colon shows the character error", async () => {
    begin();
    await commitInlineRename("a/b.md", "key");
    expect(useInlineRename.getState().current?.error).toBe("Names can't contain / or :");
    await commitInlineRename("a:b.md", "key");
    expect(useInlineRename.getState().current?.error).toBe("Names can't contain / or :");
    expect(renameContent).not.toHaveBeenCalled();
  });

  it("a name taken on disk since the listing shows the taken error", async () => {
    renameContent.mockResolvedValue({ ok: false, error: "target already exists: x" });
    begin();
    await commitInlineRename("idea.md", "key");
    expect(useInlineRename.getState().current).toMatchObject({
      busy: false,
      error: "A file named “idea.md” already exists here",
    });
  });

  it("holds the rename while the open doc has unsaved text", async () => {
    setTileFileDirty(`doc:${PATH}`, true, "area");
    begin();
    await commitInlineRename("idea.md", "key");
    expect(renameContent).not.toHaveBeenCalled();
    expect(useInlineRename.getState().current?.error).toBe("Save or discard your changes first");
  });

  it("renames a folder with no tab to follow", async () => {
    renameContent.mockResolvedValue({ ok: true, newPath: "/c/Notes" });
    begin({ path: "/c/New folder", startName: "New folder", isDir: true, dir: "/c" });
    await commitInlineRename("Notes", "key");
    expect(renameContent).toHaveBeenCalledWith("/c/New folder", "Notes");
    expect(closeFileAreaTab).not.toHaveBeenCalled();
    expect(useInlineRename.getState().current).toBeNull();
  });
});
