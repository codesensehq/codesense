// SPDX-License-Identifier: MIT
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CodeEditorHandle } from "@/shared/components/code-editor";

import { resetTileEditorHandlesForTests, setTileEditorHandle } from "../lib/tile-editor-handle";
import { resetTileFileEditForTests, setTileFileEditing } from "../lib/tile-file-edit";
import { MarkdownAppBar } from "./markdown-app-bar";

const KEY = "doc:acme:core/a.md";

function editor() {
  return {
    wrapSelection: vi.fn(),
    prefixLines: vi.fn(),
    insertText: vi.fn(),
  } as unknown as CodeEditorHandle & {
    wrapSelection: ReturnType<typeof vi.fn>;
    prefixLines: ReturnType<typeof vi.fn>;
    insertText: ReturnType<typeof vi.fn>;
  };
}

afterEach(() => {
  cleanup();
  resetTileFileEditForTests();
  resetTileEditorHandlesForTests();
});

describe("MarkdownAppBar", () => {
  it("is hidden in Rendered and shown in Source, 28 px high", () => {
    render(<MarkdownAppBar tileKey={KEY} />);
    expect(screen.queryByTestId("markdown-app-bar")).toBeNull();
    act(() => setTileFileEditing(KEY, true));
    const bar = screen.getByTestId("markdown-app-bar");
    expect(bar.className).toContain("h-7");
  });

  it("has heading, bold, italic, link, list, code and table, in that order", () => {
    act(() => setTileFileEditing(KEY, true));
    render(<MarkdownAppBar tileKey={KEY} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Heading",
      "Bold",
      "Italic",
      "Link",
      "List",
      "Code",
      "Table",
    ]);
  });

  it("keeps only heading and bold in a narrow tile", () => {
    act(() => setTileFileEditing(KEY, true));
    render(<MarkdownAppBar tileKey={KEY} />);
    const shown = screen
      .getAllByRole("button")
      .filter((b) => !b.className.includes("hidden"))
      .map((b) => b.getAttribute("aria-label"));
    expect(shown).toEqual(["Heading", "Bold"]);
  });

  it("is disabled until the editor has loaded, then edits it", () => {
    act(() => setTileFileEditing(KEY, true));
    render(<MarkdownAppBar tileKey={KEY} />);
    expect(screen.getByLabelText("Bold")).toHaveProperty("disabled", true);
    const e = editor();
    act(() => setTileEditorHandle(KEY, "tiles", e));
    fireEvent.click(screen.getByLabelText("Bold"));
    expect(e.wrapSelection).toHaveBeenCalledWith("**");
    fireEvent.click(screen.getByLabelText("Italic"));
    expect(e.wrapSelection).toHaveBeenCalledWith("*");
    fireEvent.click(screen.getByLabelText("Link"));
    expect(e.wrapSelection).toHaveBeenCalledWith("[", "](url)");
    fireEvent.click(screen.getByLabelText("Code"));
    expect(e.wrapSelection).toHaveBeenCalledWith("`");
    fireEvent.click(screen.getByLabelText("Heading"));
    expect(e.prefixLines).toHaveBeenCalledWith("## ");
    fireEvent.click(screen.getByLabelText("List"));
    expect(e.prefixLines).toHaveBeenCalledWith("- ");
    fireEvent.click(screen.getByLabelText("Table"));
    expect(e.insertText).toHaveBeenCalledWith(expect.stringMatching(/^\| .*\|\n\| --- /));
  });

  it("does not take focus from the editor on a press", () => {
    act(() => setTileFileEditing(KEY, true));
    render(<MarkdownAppBar tileKey={KEY} />);
    act(() => setTileEditorHandle(KEY, "tiles", editor()));
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    screen.getByLabelText("Bold").dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });
});
