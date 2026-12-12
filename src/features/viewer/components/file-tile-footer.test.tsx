// SPDX-License-Identifier: MIT
/** A clean outside write: the footer says what happened for 10 s, and the body is highlighted for 3 s. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { noteFileWriter, resetFileSaveStateForTests } from "@/shared/tiling/file-save-state";

import { FLASH_MS, FOOTER_MS, FileTileFooter } from "./file-tile-footer";

const FILE = "/orgs/acme/core/content/a.md";

beforeEach(() => {
  vi.useFakeTimers();
  useFileRefreshStore.setState({ fileChangedAt: {} });
});
afterEach(() => {
  vi.useRealTimers();
  resetFileSaveStateForTests();
});

const flashed = () => document.querySelector("[data-outside-flash]") !== null;

describe("FileTileFooter", () => {
  it("shows nothing until the file changes outside", () => {
    render(<FileTileFooter path={FILE}>body</FileTileFooter>);
    expect(screen.queryByTestId("file-tile-updated")).toBeNull();
    expect(flashed()).toBe(false);
  });

  it("names the writer with 'just now' and highlights for three seconds", () => {
    noteFileWriter(FILE, "coordinator");
    render(<FileTileFooter path={FILE}>body</FileTileFooter>);
    act(() => useFileRefreshStore.setState({ fileChangedAt: { [FILE]: Date.now() + 5000 } }));
    expect(screen.getByTestId("file-tile-updated").textContent).toBe(
      "Updated by coordinator · just now",
    );
    expect(flashed()).toBe(true);
    act(() => void vi.advanceTimersByTime(FLASH_MS));
    expect(flashed()).toBe(false);
    expect(screen.getByTestId("file-tile-updated")).toBeTruthy();
  });

  it("says the tile reloaded when the writer is unknown, with a hover title", () => {
    render(<FileTileFooter path={FILE}>body</FileTileFooter>);
    act(() => useFileRefreshStore.setState({ fileChangedAt: { [FILE]: Date.now() + 5000 } }));
    const footer = screen.getByTestId("file-tile-updated");
    expect(footer.textContent).toBe("Reloaded · changed outside CodeSense · just now");
    expect(footer.getAttribute("title")).toMatch(/changed on disk.*reloaded/);
  });

  it("hides itself after ten seconds", () => {
    render(<FileTileFooter path={FILE}>body</FileTileFooter>);
    act(() => useFileRefreshStore.setState({ fileChangedAt: { [FILE]: Date.now() + 5000 } }));
    act(() => void vi.advanceTimersByTime(FOOTER_MS - 1));
    expect(screen.queryByTestId("file-tile-updated")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByTestId("file-tile-updated")).toBeNull();
  });

  it("shows nothing for a change already there when the tile mounted", () => {
    useFileRefreshStore.setState({ fileChangedAt: { [FILE]: Date.now() } });
    render(<FileTileFooter path={FILE}>body</FileTileFooter>);
    expect(screen.queryByTestId("file-tile-updated")).toBeNull();
  });

  it("holds the footer back while the file has unsaved edits", () => {
    render(
      <FileTileFooter path={FILE} dirty>
        body
      </FileTileFooter>,
    );
    act(() => useFileRefreshStore.setState({ fileChangedAt: { [FILE]: Date.now() + 5000 } }));
    expect(screen.queryByTestId("file-tile-updated")).toBeNull();
  });
});
