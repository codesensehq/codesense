// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const bus = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  unlisten: vi.fn(),
}));
const pins = vi.hoisted(() => ({
  read: vi.fn(async () => ["agent:acme:new/lead"]),
  write: vi.fn(async (): Promise<{ ok: true } | { refused: "full" }> => ({ ok: true })),
}));

vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: async (
    event: string,
    scope: string,
    handler: (e: { payload: unknown }) => void,
  ) => {
    bus.handlers.set(`${event} ${scope}`, handler);
    return bus.unlisten;
  },
}));
vi.mock("@/shared/stores/window-pins", () => ({
  readWindowPins: pins.read,
  writeWindowPins: pins.write,
  WINDOW_PINS_MAX: 64,
}));

import { WINDOW_PINS_CHANGED_EVENT } from "@/tauri/events";

import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  BAR_FOLD_KEY,
  BAR_FOLD_LINE,
  BAR_FULL_LINE,
  followPinRewrites,
  openLastPinOverlay,
  replacePins,
  setBarFolded,
  usePinnedEdge,
} from "./pinned-edge-store";

afterEach(() => {
  bus.handlers.clear();
  bus.unlisten.mockReset();
  pins.read.mockClear();
  pins.write.mockClear();
  usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
  useViewerStore.setState({ rightPaneOpen: false, rightPaneRatio: 0.33 });
  resetStatusLineForTests();
});

describe("followPinRewrites", () => {
  it("reads this window's pins again when a rename rewrote its org's pins, and only then", async () => {
    const stop = followPinRewrites("acme");
    await vi.waitFor(() =>
      expect(bus.handlers.has(`${WINDOW_PINS_CHANGED_EVENT} every-window`)).toBe(true),
    );
    const fire = bus.handlers.get(`${WINDOW_PINS_CHANGED_EVENT} every-window`)!;

    fire({ payload: { org: "beta" } });
    expect(pins.read).not.toHaveBeenCalled();

    fire({ payload: { org: "acme" } });
    await vi.waitFor(() => expect(usePinnedEdge.getState().pins).toEqual(["agent:acme:new/lead"]));
    expect(pins.read).toHaveBeenCalledTimes(1);

    stop();
    await vi.waitFor(() => expect(bus.unlisten).toHaveBeenCalledTimes(1));
  });
});

describe("the pin cap", () => {
  it("keeps any number of pins the store keeps, with no chooser", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `file:pin-${i}.md`);
    await expect(replacePins(twelve)).resolves.toBe(true);
    expect(usePinnedEdge.getState().pins).toEqual(twelve);
    expect(usePinnedEdge.getState()).not.toHaveProperty("chooser");
  });

  it("a refused full bar keeps the pins it had and posts the status line", async () => {
    usePinnedEdge.setState({ pins: ["notes:scratch"] });
    pins.write.mockResolvedValueOnce({ refused: "full" });
    await expect(replacePins(["notes:scratch", "file:a.md"])).resolves.toBe(false);
    expect(usePinnedEdge.getState().pins).toEqual(["notes:scratch"]);
    expect(getStatusLineState().line?.text).toBe(BAR_FULL_LINE);
  });
});

describe("⌘J", () => {
  it("toggles the docked bar on the last pin without the flag-off pane's notes load", () => {
    const loadNotes = vi.fn();
    const persistState = vi.fn();
    useViewerStore.setState({ loadNotes, persistState });
    usePinnedEdge.setState({ pins: ["notes:scratch", "file:a.md"], lastUsed: "file:a.md" });
    openLastPinOverlay();
    expect(usePinnedEdge.getState().open).toBe("file:a.md");
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    openLastPinOverlay();
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
    expect(loadNotes).not.toHaveBeenCalled();
    expect(persistState).toHaveBeenCalledTimes(2);
  });

  it("folded, opens the bar over the tiles and writes nothing the docked bar keeps", () => {
    const persistState = vi.fn();
    useViewerStore.setState({ persistState });
    usePinnedEdge.setState({ pins: ["notes:scratch"], folded: true });
    openLastPinOverlay();
    expect(usePinnedEdge.getState()).toMatchObject({ open: "notes:scratch", overlay: true });
    expect(getStatusLineState().line).toMatchObject({ key: BAR_FOLD_KEY, text: BAR_FOLD_LINE });
    openLastPinOverlay();
    expect(usePinnedEdge.getState().overlay).toBe(false);
    expect(useViewerStore.getState()).toMatchObject({ rightPaneOpen: false, rightPaneRatio: 0.33 });
    expect(persistState).not.toHaveBeenCalled();
  });
});

describe("the fold", () => {
  it("says why once per fold, and an unfold closes the overlay", () => {
    setBarFolded(true);
    setBarFolded(true);
    expect(getStatusLineState().line).toMatchObject({ key: BAR_FOLD_KEY, text: BAR_FOLD_LINE });
    usePinnedEdge.setState({ open: "notes:scratch", overlay: true });
    setBarFolded(false);
    expect(usePinnedEdge.getState().overlay).toBe(false);
  });
});
