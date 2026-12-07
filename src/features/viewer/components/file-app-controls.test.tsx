// SPDX-License-Identifier: MIT
/** The tab bar's save state: Edited, Saving…, Saved (then gone), the error in words, Read only. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetFileSaveStateForTests, setFileSaveState } from "@/shared/tiling/file-save-state";

import { FileAppControls, SAVED_FADE_MS } from "./file-app-controls";

const MD = "/orgs/acme/core/content/a.md";
const MD_PATH = MD;
const KEY = "doc:acme:core/a.md";
vi.mock("@/shared/tiling/tile-kinds", async (orig) => ({
  ...(await orig<typeof import("@/shared/tiling/tile-kinds")>()),
  tileRefOfKey: (key: string) =>
    key === "doc:acme:core/a.md"
      ? { kind: "file", path: "/orgs/acme/core/content/a.md" }
      : { kind: "file", path: "/orgs/acme/core/content/p.html" },
}));

vi.mock("../lib/tile-doc-file", () => ({
  useTileDocFile: (key: string) => ({
    filePath: key === "doc:acme:core/a.md" ? MD_PATH : "/orgs/acme/core/content/p.html",
  }),
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  resetFileSaveStateForTests();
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

  it("shows Read only for a type that does not save", () => {
    render(<FileAppControls tileKey="doc:acme:core/p.html" />);
    expect(state()?.textContent).toBe("Read only");
  });
});
