// SPDX-License-Identifier: MIT
/** Under the right slot there is no right pane: the store's toggle shows and hides the right area,
 *  and the pane's focus toggle does nothing. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));

const { useViewerStore } = await import("./viewer-store");
const { toggleRightPaneWithFocus } = await import("@/features/viewer/lib/focus-cascade");

const s = () => useViewerStore.getState();

beforeEach(() => {
  useViewerStore.setState({ rightPaneOpen: false });
  s().applyLayout({ kind: "bottomSlot", on: true });
});
afterEach(() => {
  s().applyLayout({ kind: "rightSlot", on: false });
  s().applyLayout({ kind: "bottomSlot", on: false });
});

describe("toggling the right pane", () => {
  it("opens it with the right slot off", () => {
    s().toggleRightPane();
    expect(s().rightPaneOpen).toBe(true);
  });

  it("shows and hides the right area with the right slot on, from the store", () => {
    s().applyLayout({ kind: "rightSlot", on: true });
    s().toggleRightPane();
    expect(s().rightPaneOpen).toBe(true);
    s().toggleRightPane();
    expect(s().rightPaneOpen).toBe(false);
  });

  it("does nothing with the right slot on, with focus", () => {
    s().applyLayout({ kind: "rightSlot", on: true });
    toggleRightPaneWithFocus("acme:dev");
    expect(s().rightPaneOpen).toBe(false);
  });
});
