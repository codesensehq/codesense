// SPDX-License-Identifier: MIT
/** A clean outside write: the footer names the writer, and the body is highlighted for 3 s. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { noteFileWriter, resetFileSaveStateForTests } from "@/shared/tiling/file-save-state";

import { FLASH_MS, FileTileFooter } from "./file-tile-footer";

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
