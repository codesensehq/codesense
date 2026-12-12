// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMovableReporter, startBodyMovable } from "./body-movable";
import { applyWindowClaimed } from "./window-claimed";

/** What the real reporter reads of each body, set by the test. */
const body = vi.hoisted(() => ({
  owned: new Set<string>(),
  visible: new Set<string>(),
  busy: new Set<string>(),
  mounted: new Set<string>(),
  visibleListeners: new Set<(tile: string) => void>(),
  dirtyListeners: new Map<string, () => void>(),
  sent: [] as string[],
}));

vi.mock("./tile-body-owner", () => ({
  tileOwnedHere: (tile: string) => body.owned.has(tile),
  tileBodyVisible: (tile: string) => body.visible.has(tile),
  tileBodyMounted: (tile: string) => body.mounted.has(tile),
  tileTeams: () => new Map<string, string>(),
  onTileVisible: (listener: (tile: string) => void) => {
    body.visibleListeners.add(listener);
    return () => body.visibleListeners.delete(listener);
  },
}));
vi.mock("./hand-off-tile", () => ({ tileBusy: (tile: string) => body.busy.has(tile) }));
vi.mock("@/features/viewer/lib/tile-dirty-guard", () => ({
  subscribeTileDirty: (tile: string, changed: () => void) => {
    body.dirtyListeners.set(tile, changed);
    return () => body.dirtyListeners.delete(tile);
  },
}));
vi.mock("@/tauri/commands", () => ({
  windowBodyMovable: async (key: { id: string }) => {
    body.sent.push(key.id);
  },
}));

/** A reporter over a body whose state the test sets. */
function reporter() {
  const state = {
    visible: new Set<string>(),
    dirty: new Set<string>(),
  };
  const sent: string[] = [];
  const r = createMovableReporter({
    movable: (tile) => !state.visible.has(tile) && !state.dirty.has(tile),
    send: (tile) => sent.push(tile),
  });
  return { r, state, sent };
}

describe("window_body_movable", () => {
  it("is sent once on entry to the claimed set for a body in a background tab", () => {
    const { r, sent } = reporter();
    r.claimed(["a"]);
    r.changed("a");
    expect(sent).toEqual(["a"]);
  });

  it("is sent only for a claimed tile", () => {
    const { r, sent } = reporter();
    r.changed("a");
    expect(sent).toEqual([]);
  });

  it("is not sent on entry while the body is visible or dirty, then once on each edge", () => {
    const { r, state, sent } = reporter();
    state.visible.add("a");
    state.dirty.add("b");
    r.claimed(["a", "b"]);
    expect(sent).toEqual([]);
    state.visible.delete("a");
    r.changed("a");
    r.changed("a");
    state.dirty.delete("b");
    r.changed("b");
    expect(sent).toEqual(["a", "b"]);
    state.visible.add("a");
    r.changed("a");
    state.visible.delete("a");
    r.changed("a");
    expect(sent).toEqual(["a", "b", "a"]);
  });

  it("a save of a visible body sends nothing", () => {
    const { r, state, sent } = reporter();
    state.visible.add("a");
    state.dirty.add("a");
    r.claimed(["a"]);
    state.dirty.delete("a");
    r.changed("a");
    expect(sent).toEqual([]);
  });

  it("a tile that leaves and re-enters the set reports again", () => {
    const { r, sent } = reporter();
    r.claimed(["a"]);
    r.claimed([]);
    r.claimed(["a"]);
    expect(sent).toEqual(["a", "a"]);
  });
});

describe("startBodyMovable", () => {
  /** A doc tile, whose team its id names. */
  const DOC = "doc:org:team/a.md";
  let stop: (() => void) | null = null;

  afterEach(() => {
    stop?.();
    stop = null;
    applyWindowClaimed([]);
    for (const set of [body.owned, body.visible, body.busy, body.mounted]) set.clear();
    body.sent.length = 0;
  });

  /** A body mounted here is flushed and let go by the ack, as one never mounted acks at once;
   *  both are reported, and neither is when it is visible or busy. */
  describe.each([false, true])("with the body mounted: %s", (mounted) => {
    beforeEach(() => {
      if (mounted) body.mounted.add(DOC);
    });

    it("reports an owned body that is neither visible nor busy, as the ack would let it go", () => {
      body.owned.add(DOC);
      stop = startBodyMovable();
      applyWindowClaimed([DOC]);
      expect(body.sent).toEqual([DOC]);
    });

    it("does not report a visible or busy body, and reports it once it is neither", () => {
      body.owned.add(DOC);
      body.visible.add(DOC);
      stop = startBodyMovable();
      applyWindowClaimed([DOC]);
      expect(body.sent).toEqual([]);
      body.visible.delete(DOC);
      body.busy.add(DOC);
      body.visibleListeners.forEach((l) => l(DOC));
      expect(body.sent).toEqual([]);
      body.busy.delete(DOC);
      body.dirtyListeners.get(DOC)?.();
      expect(body.sent).toEqual([DOC]);
    });
  });

  it("does not report a body this window does not own", () => {
    stop = startBodyMovable();
    applyWindowClaimed([DOC]);
    expect(body.sent).toEqual([]);
  });
});
