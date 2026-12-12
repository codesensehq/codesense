// SPDX-License-Identifier: MIT
/** The tab bar's save state: Edited, Saving…, Saved (then gone), the error in words, Read only. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetFileSaveStateForTests, setFileSaveState } from "@/shared/tiling/file-save-state";

import {
  isTileFileEditing,
  resetTileFileEditForTests,
  setTileFileEditing,
} from "../lib/tile-file-edit";
import { registerTileFlush, resetTileFlushesForTests } from "../lib/tile-save-flush";

import { FileAppControls, SAVED_FADE_MS } from "./file-app-controls";

const MD = "/orgs/acme/core/content/a.md";
const KEY = "doc:acme:core/a.md";
const HTML_KEY = "doc:acme:core/p.html";
const CODE_KEY = "doc:acme:core/app.ts";
const PATHS: Record<string, string> = vi.hoisted(() => ({
  "doc:acme:core/a.md": "/orgs/acme/core/content/a.md",
  "doc:acme:core/p.html": "/orgs/acme/core/content/p.html",
  "doc:acme:core/app.ts": "/orgs/acme/core/content/app.ts",
}));
vi.mock("@/shared/tiling/tile-kinds", async (orig) => ({
  ...(await orig<typeof import("@/shared/tiling/tile-kinds")>()),
  tileRefOfKey: (key: string) => ({ kind: "file", path: PATHS[key] }),
}));
const fit = vi.hoisted(() => ({ folders: true }));
vi.mock("@/shared/tiling/use-tile-size-class", async (orig) => ({
  ...(await orig<typeof import("@/shared/tiling/use-tile-size-class")>()),
  useTabBarFit: () => ({ folders: fit.folders, agentNames: true, fits: 4 }),
}));

vi.mock("../lib/tile-doc-file", () => ({
  useTileDocFile: (key: string) => ({ filePath: PATHS[key] }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  fit.folders = true;
});
afterEach(() => {
  vi.useRealTimers();
  resetFileSaveStateForTests();
  resetTileFileEditForTests();
  resetTileFlushesForTests();
});

const state = () => screen.queryByTestId("file-save-state");

describe("FileAppControls", () => {
  it("walks Edited, Saving…, Saved and fades Saved after two seconds", () => {
    render(<FileAppControls tileKey={KEY} />);
    expect(state()).toBeNull();
    act(() => setFileSaveState(MD, { kind: "edited" }));
    expect(state()?.textContent).toBe("Edited");
    act(() => setFileSaveState(MD, { kind: "saving" }));
    expect(state()?.textContent).toBe("Saving…");
    act(() => setFileSaveState(MD, { kind: "saved" }));
    expect(state()?.textContent).toBe("Saved");
    act(() => void vi.advanceTimersByTime(SAVED_FADE_MS));
    expect(state()).toBeNull();
  });

  it("says a failed save in words, with the reason on hover", () => {
    render(<FileAppControls tileKey={KEY} />);
    act(() => setFileSaveState(MD, { kind: "error", message: "disk full" }));
    expect(state()?.getAttribute("data-state")).toBe("error");
    expect(state()?.textContent).toBe("Couldn’t save");
    expect(state()?.getAttribute("title")).toBe("disk full");
  });

  it("shows Read only for a file the app will not edit, in the place of the save state", () => {
    render(<FileAppControls tileKey={CODE_KEY} />);
    expect(state()).toBeNull();
    act(() => setFileSaveState("/orgs/acme/core/content/app.ts", { kind: "readonly" }));
    expect(state()?.textContent).toBe("Read only");
    expect(state()?.getAttribute("data-state")).toBe("read-only");
  });

  it("shows no Read only chip for an HTML file: it saves from Source", () => {
    render(<FileAppControls tileKey={HTML_KEY} />);
    expect(state()).toBeNull();
  });
});

describe("the Rendered · Source switch", () => {
  const radio = (name: string) => screen.getByRole("radio", { name });

  it("is in the bar for Markdown and HTML, Rendered first, and not for code", () => {
    const { unmount } = render(<FileAppControls tileKey={KEY} />);
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Rendered", "Source"]);
    expect(radio("Rendered").getAttribute("aria-checked")).toBe("true");
    unmount();
    render(<FileAppControls tileKey={HTML_KEY} />);
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    cleanup();
    render(<FileAppControls tileKey={CODE_KEY} />);
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("comes before the save state", () => {
    render(<FileAppControls tileKey={KEY} />);
    act(() => setFileSaveState(MD, { kind: "edited" }));
    const bar = screen.getByTestId("file-mode-switch");
    expect(
      bar.compareDocumentPosition(screen.getByTestId("file-save-state")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("sets the tile's one mode flag: Source turns editing on, Rendered saves first and turns it off", async () => {
    render(<FileAppControls tileKey={KEY} />);
    fireEvent.click(radio("Source"));
    expect(isTileFileEditing(KEY)).toBe(true);
    expect(radio("Source").getAttribute("aria-checked")).toBe("true");
    const flush = vi.fn(async () => null);
    registerTileFlush(KEY, "tiles", flush);
    await act(async () => void fireEvent.click(radio("Rendered")));
    expect(flush).toHaveBeenCalledTimes(1);
    expect(isTileFileEditing(KEY)).toBe(false);
  });

  it("follows the flag when ⇧⌘V (or anything else) sets it", () => {
    render(<FileAppControls tileKey={KEY} />);
    act(() => setTileFileEditing(KEY, true));
    expect(radio("Source").getAttribute("aria-checked")).toBe("true");
  });

  it("stays in Source when the save fails", async () => {
    render(<FileAppControls tileKey={KEY} />);
    fireEvent.click(radio("Source"));
    registerTileFlush(KEY, "tiles", async () => "Disk is full.");
    await act(async () => void fireEvent.click(radio("Rendered")));
    expect(isTileFileEditing(KEY)).toBe(true);
  });

  it("leaves the bar under 420 px (the ⋯ carries it)", () => {
    fit.folders = false;
    render(<FileAppControls tileKey={KEY} />);
    expect(screen.queryByRole("radio")).toBeNull();
  });
});
