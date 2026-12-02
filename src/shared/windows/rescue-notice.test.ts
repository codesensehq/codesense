// SPDX-License-Identifier: MIT
/** A rescued window says so once: the listener registers on this window's webview handle,
 *  names a satellite by its item and `main` as "This window", and shows one text-only toast
 *  per notice through sonner's live region. */
import { act, render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  label: "main",
  /** The handlers registered on each window's own handle. */
  handlers: new Map<string, ((event: { payload: unknown }) => void)[]>(),
  unlistened: 0,
}));

const mocks = vi.hoisted(() => ({ handleListen: vi.fn(), globalListen: vi.fn() }));

// The satellite root's other rows listen globally; the rescue notice never does.
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string) => {
    mocks.globalListen(event);
    return () => {};
  },
  emitTo: vi.fn(async () => {}),
}));

vi.mock("@/shared/lib/current-window", () => ({
  MAIN_WINDOW_LABEL: "main",
  currentWindowLabel: () => state.label,
  isMainWindow: () => state.label === "main",
  currentWindow: () => ({ setTitle: async () => {} }),
  currentWebviewWindow: () => {
    const label = state.label;
    return {
      listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
        mocks.handleListen(event);
        state.handlers.set(label, [...(state.handlers.get(label) ?? []), handler]);
        return () => {
          state.unlistened += 1;
        };
      },
    };
  },
  closeCurrentWindow: async () => {},
}));

import { Toaster } from "@/components/ui/sonner";

import { BOOT_EXPORTS } from "./boot-inventory";
import { TAB_ITEM_KIND } from "./item-key";
import {
  RESCUED_EVENT,
  rescuedWindowTitle,
  rescueNoticeText,
  useRescueNoticeListener,
} from "./rescue-notice";
import { installSliceSource, type SliceSource, type SliceView } from "./slice";

const RELEASE_PREP: SliceView = {
  label: "pane-1",
  layoutRef: null,
  items: [{ kind: TAB_ITEM_KIND, team: "acme/web", id: "notes/Release prep" }],
  number: 2,
};

function source(slice: SliceView | null): SliceSource {
  return { current: () => slice, subscribe: () => () => {} };
}

/** Rust's `emit_to(label, "window:rescued", {reason})`: only `label`'s handle hears it. */
function emitTo(label: string) {
  act(() => {
    for (const handler of state.handlers.get(label) ?? []) {
      handler({ payload: { reason: "displayGone" } });
    }
  });
}

function liveRegion(): HTMLElement {
  const region = document.querySelector<HTMLElement>('[aria-live="polite"]');
  if (!region) throw new Error("no sonner live region");
  return region;
}

const SATELLITE_TEXT =
  "Release prep moved here because its display is gone. It goes back when you plug it in.";
const MAIN_TEXT =
  "This window moved here because its display is gone. It goes back when you plug it in.";

let uninstall: () => void = () => {};

beforeEach(() => {
  state.label = "main";
  state.handlers = new Map();
  state.unlistened = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  uninstall();
  vi.restoreAllMocks();
});

describe("rescuedWindowTitle", () => {
  it("names a satellite by its item, and main or a satellite with no item as This window", () => {
    expect(rescuedWindowTitle(false, RELEASE_PREP)).toBe("Release prep");
    expect(rescuedWindowTitle(true, RELEASE_PREP)).toBe("This window");
    expect(rescuedWindowTitle(false, null)).toBe("This window");
    expect(rescuedWindowTitle(false, { ...RELEASE_PREP, layoutRef: "grp_a" })).toBe("This window");
    expect(rescueNoticeText("Release prep")).toBe(SATELLITE_TEXT);
  });
});

describe("useRescueNoticeListener", () => {
  it("registers once, on this window's webview handle, and unlistens on unmount", async () => {
    const { unmount } = renderHook(() => useRescueNoticeListener());
    await vi.waitFor(() => expect(state.handlers.get("main")).toHaveLength(1));
    expect(mocks.handleListen).toHaveBeenCalledTimes(1);
    expect(mocks.handleListen).toHaveBeenCalledWith(RESCUED_EVENT);
    expect(RESCUED_EVENT).toBe("window:rescued");
    expect(mocks.globalListen).not.toHaveBeenCalled();
    unmount();
    await vi.waitFor(() => expect(state.unlistened).toBe(1));
  });

  it("in a satellite, shows the item's copy once, text only, through the live region", async () => {
    state.label = "pane-1";
    uninstall = installSliceSource(source(RELEASE_PREP));
    render(createElement(Toaster));
    renderHook(() => useRescueNoticeListener());
    await vi.waitFor(() => expect(state.handlers.get("pane-1")).toHaveLength(1));
    emitTo("pane-1");
    await vi.waitFor(() => expect(liveRegion().textContent).toContain(SATELLITE_TEXT));
    expect(screen.getAllByText(SATELLITE_TEXT)).toHaveLength(1);
    expect(liveRegion().querySelector("svg")).toBeNull();
  });

  it("in main, says This window", async () => {
    render(createElement(Toaster));
    renderHook(() => useRescueNoticeListener());
    await vi.waitFor(() => expect(state.handlers.get("main")).toHaveLength(1));
    emitTo("main");
    await vi.waitFor(() => expect(liveRegion().textContent).toContain(MAIN_TEXT));
  });

  it("never hears a notice sent to another window", async () => {
    state.label = "pane-1";
    uninstall = installSliceSource(source(RELEASE_PREP));
    render(createElement(Toaster));
    renderHook(() => useRescueNoticeListener());
    await vi.waitFor(() => expect(state.handlers.get("pane-1")).toHaveLength(1));
    emitTo("pane-2");
    expect(screen.queryByText(SATELLITE_TEXT)).toBeNull();
  });
});

describe("in the satellite root", () => {
  it("a notice delivered at ready shows its toast", async () => {
    state.label = "pane-1";
    for (const id of Object.keys(BOOT_EXPORTS)) {
      if (id !== "useRescueNoticeListener") vi.spyOn(BOOT_EXPORTS, id).mockImplementation(() => {});
    }
    const { SatelliteRoot } = await import("./satellite-root");
    render(createElement(SatelliteRoot, { source: source(RELEASE_PREP), renderer: () => null }));
    await vi.waitFor(() => expect(state.handlers.get("pane-1")).toHaveLength(1));
    emitTo("pane-1");
    await vi.waitFor(() => expect(screen.getByText(SATELLITE_TEXT)).toBeTruthy());
    expect(mocks.globalListen).not.toHaveBeenCalledWith(RESCUED_EVENT);
  }, 60_000);
});
