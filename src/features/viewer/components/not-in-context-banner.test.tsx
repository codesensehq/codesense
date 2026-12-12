// SPDX-License-Identifier: MIT
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const inContext = vi.fn<(path: string) => Promise<boolean>>();
const ingest = vi.fn();

vi.mock("@/tauri/commands", () => ({ fileInContext: (p: string) => inContext(p) }));
vi.mock("@/features/viewer/components/code-file-viewer", () => ({
  CodeFileViewer: ({ filePath }: { filePath: string }) => <p>source of {filePath}</p>,
}));
vi.mock("@/features/dashboard/lib/structural-ops", () => ({
  ingestFileUnique: (...args: unknown[]) => ingest(...args),
}));

const { OutsideContextFrame, addToContext, outsideView } = await import("./not-in-context-banner");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("addToContext", () => {
  const org = { slug: "acme/ctx", org_root: "/orgs/acme" };

  it("copies into the team's content and says where it went", async () => {
    ingest.mockResolvedValue({ ok: true, path: "/orgs/acme/alpha/content/notes-2.md" });
    const result = await addToContext("/Volumes/Shared/Downloads/notes.md", org, "alpha");
    expect(ingest).toHaveBeenCalledWith(
      "/Volumes/Shared/Downloads/notes.md",
      expect.stringMatching(/alpha\/content$/),
      "notes.md",
    );
    expect(result).toEqual({
      ok: true,
      path: "/orgs/acme/alpha/content/notes-2.md",
      shown: "alpha/notes-2.md",
    });
  });

  it("answers why when the copy fails", async () => {
    ingest.mockResolvedValue({ ok: false, error: "Too many files with that name" });
    expect(await addToContext("/x/a.md", org, "alpha")).toEqual({
      ok: false,
      error: "Too many files with that name",
    });
  });
});

describe("OutsideContextFrame", () => {
  const body = <div>the viewer</div>;

  it("draws the viewer alone for a file in a context", async () => {
    inContext.mockResolvedValue(true);
    render(
      <OutsideContextFrame filePath="/orgs/acme/alpha/content/a.md" tileKey="docpath:x">
        {body}
      </OutsideContextFrame>,
    );
    await waitFor(() => expect(inContext).toHaveBeenCalled());
    expect(screen.getByText("the viewer")).toBeTruthy();
    expect(document.querySelector("[data-not-in-context]")).toBeNull();
  });

  it("draws the banner over a file it can preview from outside", async () => {
    inContext.mockResolvedValue(false);
    render(
      <OutsideContextFrame filePath="/Volumes/Shared/Downloads/a.md" tileKey="docpath:x">
        {body}
      </OutsideContextFrame>,
    );
    expect(await screen.findByText("Not in your context")).toBeTruthy();
    expect(screen.getByText("the viewer")).toBeTruthy();
  });

  it("says why instead of drawing a viewer it can't fill", async () => {
    inContext.mockResolvedValue(false);
    render(
      <OutsideContextFrame filePath="/Volumes/Shared/Downloads/budget.xlsx" tileKey="docpath:x">
        {body}
      </OutsideContextFrame>,
    );
    expect(await screen.findByText("Add to context to view budget.xlsx.")).toBeTruthy();
    expect(screen.queryByText("the viewer")).toBeNull();
  });

  it("shows outside HTML as source, never rendered, until it's added", async () => {
    inContext.mockResolvedValue(false);
    render(
      <OutsideContextFrame filePath="/Volumes/Shared/Downloads/page.html" tileKey="docpath:x">
        {body}
      </OutsideContextFrame>,
    );
    expect(await screen.findByText("Add to context to render")).toBeTruthy();
    expect(screen.getByText("source of /Volumes/Shared/Downloads/page.html")).toBeTruthy();
    expect(screen.queryByText("the viewer")).toBeNull();
  });
});

describe("outsideView", () => {
  it("previews what runs nothing, shows HTML as source, and holds back the rest", () => {
    const at = (name: string) => outsideView(`/Volumes/Shared/${name}`);
    expect(["a.md", "a.ts", "a.excalidraw", "a.png", "a.JPG", "a.pdf"].map(at)).toEqual(
      Array(6).fill("viewer"),
    );
    expect(at("a.html")).toBe("source");
    expect(["a.svg", "a.docx", "a.xlsx"].map(at)).toEqual(["none", "none", "none"]);
  });
});
