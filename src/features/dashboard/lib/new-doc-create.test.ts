// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

import { createNew, type NewDocDeps } from "./new-doc-create";
import { NEW_DOC_TYPES, NEW_FOLDER, NEW_OTHER } from "./new-doc-types";

const MD = NEW_DOC_TYPES[0];
const DRAWING = NEW_DOC_TYPES[1];

function deps(over: Partial<NewDocDeps> = {}): NewDocDeps {
  return {
    createFile: vi.fn(async () => undefined),
    createScratchFile: vi.fn(
      async (_o: string, _t: string, dir: string, name: string) => `${dir}/${name}`,
    ),
    deleteContentFile: vi.fn(async () => undefined),
    listDirectory: vi.fn(async () => []),
    writeContentFile: vi.fn(async () => undefined),
    ...over,
  };
}

const entry = (name: string) => ({
  name,
  path: `/c/${name}`,
  is_dir: false,
  extension: null,
  size: 0,
});

describe("createNew", () => {
  it("creates Untitled.md empty in the folder", async () => {
    const d = deps();
    const r = await createNew({ dir: "/c/docs", pick: MD }, d);
    expect(r).toEqual({ ok: true, path: "/c/docs/Untitled.md", name: "Untitled.md", isDir: false });
    expect(d.createFile).toHaveBeenCalledWith("/c/docs/Untitled.md", "");
  });

  it("starts a drawing with a blank scene", async () => {
    const d = deps();
    await createNew({ dir: "/c", pick: DRAWING }, d);
    const [path, content] = vi.mocked(d.createFile).mock.calls[0];
    expect(path).toBe("/c/Untitled drawing.excalidraw");
    expect(JSON.parse(content)).toMatchObject({ type: "excalidraw", elements: [] });
  });

  it("takes Untitled 2.md when Untitled.md is there, and never writes over it", async () => {
    const d = deps({ listDirectory: vi.fn(async () => [entry("Untitled.md")]) });
    const r = await createNew({ dir: "/c", pick: MD }, d);
    expect(r).toMatchObject({ ok: true, name: "Untitled 2.md" });
    expect(d.createFile).toHaveBeenCalledTimes(1);
    expect(d.createFile).toHaveBeenCalledWith("/c/Untitled 2.md", "");
  });

  it("moves to the next number when the name was taken after the listing", async () => {
    const createFile = vi
      .fn()
      .mockRejectedValueOnce(new Error("File already exists: /c/Untitled.md"))
      .mockResolvedValueOnce(undefined);
    const r = await createNew({ dir: "/c", pick: MD }, deps({ createFile }));
    expect(r).toMatchObject({ ok: true, name: "Untitled 2.md" });
  });

  it("makes a folder as a kept file inside it, under New folder, then New folder 2", async () => {
    const d = deps({ listDirectory: vi.fn(async () => [entry("New folder")]) });
    const r = await createNew({ dir: "/c", pick: NEW_FOLDER }, d);
    expect(r).toEqual({ ok: true, path: "/c/New folder 2", name: "New folder 2", isDir: true });
    expect(d.createFile).toHaveBeenCalledWith("/c/New folder 2/.gitkeep", "");
  });

  it("makes Other file… as an empty Untitled with no extension", async () => {
    const d = deps();
    const r = await createNew({ dir: "/c", pick: NEW_OTHER }, d);
    expect(r).toMatchObject({ ok: true, name: "Untitled", isDir: false });
  });

  it("reports a failed write with the name it tried, and makes nothing else", async () => {
    const d = deps({ createFile: vi.fn(async () => Promise.reject(new Error("disk full"))) });
    const r = await createNew({ dir: "/c", pick: MD }, d);
    expect(r).toEqual({ ok: false, error: "disk full", name: "Untitled.md" });
    expect(d.createFile).toHaveBeenCalledTimes(1);
  });

  it("an Only me file goes through the private space, then gets its starter", async () => {
    const d = deps();
    const r = await createNew(
      { dir: "/c/docs", pick: DRAWING, onlyMe: { org: "acme", team: "plans" } },
      d,
    );
    expect(r).toMatchObject({ ok: true, path: "/c/docs/Untitled drawing.excalidraw" });
    expect(d.createScratchFile).toHaveBeenCalledWith(
      "acme",
      "plans",
      "/c/docs",
      "Untitled drawing.excalidraw",
    );
    expect(d.writeContentFile).toHaveBeenCalledWith(
      "/c/docs/Untitled drawing.excalidraw",
      expect.stringContaining("excalidraw"),
    );
    expect(d.createFile).not.toHaveBeenCalled();
  });

  it("an Only me starter that fails to write takes the new file away again", async () => {
    const d = deps({ writeContentFile: vi.fn(async () => Promise.reject(new Error("no"))) });
    const r = await createNew({ dir: "/c", pick: DRAWING, onlyMe: { org: "a", team: "t" } }, d);
    expect(r).toMatchObject({ ok: false, error: "no" });
    expect(d.deleteContentFile).toHaveBeenCalledWith("/c/Untitled drawing.excalidraw");
  });

  it("an Only me Markdown doc needs no write after it", async () => {
    const d = deps();
    await createNew({ dir: "/c", pick: MD, onlyMe: { org: "a", team: "t" } }, d);
    expect(d.writeContentFile).not.toHaveBeenCalled();
  });
});
