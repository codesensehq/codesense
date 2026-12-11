// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const cmd = vi.hoisted(() => ({
  fileRename: vi.fn(),
  fileDuplicate: vi.fn(),
  createFile: vi.fn(),
  writeWorktreeFile: vi.fn(),
  fileRestoreRevision: vi.fn(),
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...cmd,
}));
const tiles = vi.hoisted(() => ({
  openFileInTiles: vi.fn(),
  fileTileKeyOf: vi.fn((_team: string, path: string) => `doc:o:t/${path.replace(/^\/c\//, "")}`),
  forgetFileTileState: vi.fn(),
}));
vi.mock("./tile-key-actions", async (original) => ({
  ...(await original<typeof import("./tile-key-actions")>()),
  ...tiles,
}));
const gone = vi.hoisted(() => ({ showInGonePlace: vi.fn(() => true) }));
vi.mock("./not-found-actions", async (original) => ({
  ...(await original<typeof import("./not-found-actions")>()),
  ...gone,
}));
const doc = vi.hoisted(() => ({
  readTileDocFile: vi.fn((key: string) => ({
    filePath: `/c/${key.split("/").slice(1).join("/")}`,
    teamContentPath: "/c",
    teamKey: "o:t",
  })),
}));
vi.mock("./tile-doc-file", async (original) => ({
  ...(await original<typeof import("./tile-doc-file")>()),
  ...doc,
}));
vi.mock("./tile-save-flush", () => ({ flushTileFile: vi.fn(async () => null) }));
const exp = vi.hoisted(() => ({ exportFileToPath: vi.fn(async () => {}) }));
vi.mock("./export-pdf", () => exp);
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import requests from "../../../../tests/fixtures/file-requests.json";
import { noteFileWriter } from "@/shared/tiling/file-save-state";
import { isTileFileEditing, resetTileFileEditForTests, setTileFileEditing } from "./tile-file-edit";
import { fileVersionOf } from "./file-versions";
import { requestReveal } from "./tile-file-reveal";
import {
  duplicateFileTile,
  followFileRename,
  handleFileRequest,
  newFileLike,
  renamedFileName,
  renameFileTile,
  restoreFileRevision,
} from "./file-ops";

vi.mock("@/shared/tiling/file-save-state", async (original) => ({
  ...(await original<typeof import("@/shared/tiling/file-save-state")>()),
  noteFileWriter: vi.fn(),
}));
vi.mock("./tile-file-reveal", async (original) => ({
  ...(await original<typeof import("./tile-file-reveal")>()),
  requestReveal: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  resetTileFileEditForTests();
});

describe("renamedFileName", () => {
  it("keeps the extension when none is typed, and refuses a path or an empty name", () => {
    expect(renamedFileName("plan.md", "roadmap")).toBe("roadmap.md");
    expect(renamedFileName("plan.md", "roadmap.txt")).toBe("roadmap.txt");
    expect(renamedFileName("plan.md", "a/b")).toBeNull();
    expect(renamedFileName("plan.md", "  ")).toBeNull();
    expect(renamedFileName("plan.md", "..")).toBeNull();
  });
});

describe("renameFileTile", () => {
  it("renames on disk, then moves the tab and its Source mode onto the new name", async () => {
    cmd.fileRename.mockResolvedValue({ from: "/c/plan.md", to: "/c/roadmap.md" });
    setTileFileEditing("doc:o:t/plan.md", true);
    expect(await renameFileTile("doc:o:t/plan.md", "roadmap")).toBe(true);
    expect(cmd.fileRename).toHaveBeenCalledWith("/c/plan.md", "roadmap.md");
    expect(gone.showInGonePlace).toHaveBeenCalledWith(
      expect.any(String),
      "doc:o:t/plan.md",
      "doc:o:t/roadmap.md",
    );
    expect(isTileFileEditing("doc:o:t/roadmap.md")).toBe(true);
    expect(tiles.forgetFileTileState).toHaveBeenCalledWith("doc:o:t/plan.md");
  });
  it("does nothing on disk for the same name, or an invalid one", async () => {
    expect(await renameFileTile("doc:o:t/plan.md", "plan.md")).toBe(true);
    expect(await renameFileTile("doc:o:t/plan.md", "a/b")).toBe(false);
    expect(cmd.fileRename).not.toHaveBeenCalled();
  });
  it("leaves the tab alone when the disk refuses", async () => {
    cmd.fileRename.mockRejectedValue(new Error("already exists"));
    expect(await renameFileTile("doc:o:t/plan.md", "x")).toBe(false);
    expect(gone.showInGonePlace).not.toHaveBeenCalled();
  });
});

describe("duplicateFileTile", () => {
  it("opens the copy beside the original", async () => {
    cmd.fileDuplicate.mockResolvedValue({ from: "/c/a.md", to: "/c/a copy.md" });
    expect(await duplicateFileTile("doc:o:t/a.md")).toBe(true);
    expect(tiles.openFileInTiles).toHaveBeenCalledWith(
      expect.any(String),
      "/c/a copy.md",
      undefined,
      { besideKey: "doc:o:t/a.md" },
    );
  });
});

describe("newFileLike", () => {
  it("makes Untitled with the file's extension, skipping a taken name", async () => {
    cmd.createFile
      .mockRejectedValueOnce(new Error("file already exists"))
      .mockResolvedValue(undefined);
    expect(await newFileLike("doc:o:t/dir/a.ts")).toBe(true);
    expect(cmd.createFile.mock.calls.map((c) => c[0])).toEqual([
      "/c/dir/Untitled.ts",
      "/c/dir/Untitled 2.ts",
    ]);
    expect(tiles.openFileInTiles).toHaveBeenCalled();
  });
});

describe("followFileRename", () => {
  it("is false when the names match", () => {
    expect(followFileRename("/c/a.md", "/c/a.md")).toBe(false);
  });
});

describe("handleFileRequest", () => {
  it("file.writer names the agent for each path, in one request", async () => {
    // The payload is the one the Rust side's tests pin (tests/fixtures/file-requests.json).
    const { op, args } = requests.writer;
    await handleFileRequest(op, args);
    for (const path of args.path) expect(noteFileWriter).toHaveBeenCalledWith(path, args.name);
  });
  it("file.renamed moves the tab in the team that owns the file, as Rust names it", async () => {
    const { op, args } = requests.renamed;
    expect(await handleFileRequest(op, args)).toEqual({ followed: true });
    expect(gone.showInGonePlace).toHaveBeenCalledWith(args.teamKey, args.fromKey, args.toKey);
  });
  it("file.show sets Source mode and queues the reveal", async () => {
    const { op, args } = requests.show;
    expect(await handleFileRequest(op, args)).toEqual({ shown: true });
    expect(isTileFileEditing(args.tileKey)).toBe(true);
    expect(requestReveal).toHaveBeenCalledWith(args.tileKey, { line: 42 });
  });
  it("file.show ignores a key that isn't a file tile", async () => {
    expect(await handleFileRequest("file.show", { tileKey: "agent:x" })).toEqual({ shown: false });
  });
  it("file.changed reloads the file's viewers and shows the first cell written", async () => {
    const { op, args } = requests.changed;
    const before = fileVersionOf(args.path);
    expect(await handleFileRequest(op, args)).toEqual({ shown: true });
    expect(fileVersionOf(args.path)).toBe(before + 1);
    // The tile Rust names, in the team that owns the file: never worked out here.
    expect(requestReveal).toHaveBeenCalledWith(args.tileKey, {
      cell: { sheet: "Q1 '24", address: "B2" },
    });
  });
  it("file.changed with no tile reloads the file and shows nothing", async () => {
    const { op, args } = requests.changed;
    const before = fileVersionOf(args.path);
    expect(await handleFileRequest(op, { path: args.path, at: args.at })).toEqual({ shown: false });
    expect(fileVersionOf(args.path)).toBe(before + 1);
    expect(requestReveal).not.toHaveBeenCalled();
  });
  it("file.export renders to the destination", async () => {
    const { op, args } = requests.export;
    await handleFileRequest(op, args);
    expect(exp.exportFileToPath).toHaveBeenCalledWith(args.path, "/c", args.format, args.dest);
  });
  it("rejects an unknown op", async () => {
    await expect(handleFileRequest("file.nope", {})).rejects.toThrow();
  });
});

describe("restoreFileRevision", () => {
  it("tells the file's tile to reload, since a Word or Excel file is redrawn, not watched", async () => {
    cmd.fileRestoreRevision.mockResolvedValue(undefined);
    const before = fileVersionOf("/c/report.docx");
    await expect(restoreFileRevision("/c/report.docx", "a".repeat(40))).resolves.toBe(true);
    expect(cmd.fileRestoreRevision).toHaveBeenCalledWith("/c/report.docx", "a".repeat(40));
    expect(fileVersionOf("/c/report.docx")).toBe(before + 1);
  });

  it("reloads nothing when the restore fails", async () => {
    cmd.fileRestoreRevision.mockRejectedValue(new Error("no revision"));
    const before = fileVersionOf("/c/report.docx");
    await expect(restoreFileRevision("/c/report.docx", "b".repeat(40))).resolves.toBe(false);
    expect(fileVersionOf("/c/report.docx")).toBe(before);
  });
});
