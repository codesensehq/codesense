// SPDX-License-Identifier: MIT
/**
 * Unsaved edits in file tiles: a dirty file's close asks or refuses naming the file, a confirmed
 * close keeps the mark for the close itself to drop once the tab has left, the keep-alive never
 * evicts a dirty body, and a window move reads and hears a tile's dirty state, a cell's tabs
 * included.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { beforeClose, CLOSED, registerBeforeClose } from "@/shared/tiling/tile-before-close";
import { evictHidden } from "@/shared/tiling/tile-keep-alive";

import { registerTileFlush, resetTileFlushesForTests } from "./tile-save-flush";
import {
  carryTileFileDirty,
  isTileClosing,
  isTileDirty,
  isTileFileDirty,
  isTileFileDirtyInAnyCopy,
  resetTileDirtyForTests,
  setTileClosing,
  setTileFileDirty,
  subscribeTileDirty,
} from "./tile-dirty-guard";

const PLAN = "doc:acme:core/notes/plan.md";
const HANDBOOK = "doc:acme:core/team-handbook.md";

afterEach(() => {
  resetTileDirtyForTests();
  resetTileFlushesForTests();
  useTileCellTabs.setState({ byTeam: {} });
});

describe("the close of a file tile that saves itself", () => {
  it("saves first and closes with no ask", async () => {
    setTileFileDirty(PLAN, true);
    const flush = vi.fn(async () => null);
    registerTileFlush(PLAN, "tiles", flush);
    const ask = vi.fn(async () => true);
    await expect(beforeClose([PLAN], { ask })).resolves.toEqual(CLOSED);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it("keeps the tab when the save fails, saying why", async () => {
    setTileFileDirty(PLAN, true);
    registerTileFlush(PLAN, "tiles", async () => "disk full");
    const ask = vi.fn(async () => true);
    await expect(beforeClose([PLAN], { ask })).resolves.toEqual({
      closed: false,
      reason: "saveFailed",
      fix: "Couldn't save plan.md: disk full",
      files: ["plan.md"],
    });
    expect(ask).not.toHaveBeenCalled();
    expect(isTileFileDirty(PLAN)).toBe(true);
  });
});

describe("the close of a dirty file tile", () => {
  it("lets a clean file close without asking", async () => {
    const ask = vi.fn(async () => true);
    await expect(beforeClose([PLAN], { ask })).resolves.toEqual(CLOSED);
    expect(ask).not.toHaveBeenCalled();
  });

  it("refuses with no asker, naming the file and the fix", async () => {
    setTileFileDirty(PLAN, true);
    await expect(beforeClose([PLAN])).resolves.toEqual({
      closed: false,
      reason: "unsavedEdits",
      fix: "Save or discard the edits first, or close with discard to lose them.",
      files: ["plan.md"],
    });
    expect(isTileFileDirty(PLAN)).toBe(true);
  });

  it("asks to discard, and a cancel keeps the edits and clears the closing mark", async () => {
    setTileFileDirty(PLAN, true);
    setTileClosing(PLAN);
    const ask = vi.fn(async () => false);
    const result = await beforeClose([PLAN], { ask });
    expect(ask).toHaveBeenCalledWith({
      title: "Discard unsaved edits?",
      running: ["plan.md"],
      confirmLabel: "Discard",
    });
    expect(result.closed).toBe(false);
    expect(isTileFileDirty(PLAN)).toBe(true);
    expect(isTileClosing(PLAN)).toBe(false);
  });

  it("lets the close through once discarded, or confirmed by a verb, keeping the mark", async () => {
    // The close drops the mark once the tab has left; until then the dot and keep-alive stay.
    setTileFileDirty(PLAN, true);
    await expect(beforeClose([PLAN], { ask: async () => true })).resolves.toEqual(CLOSED);
    expect(isTileFileDirty(PLAN)).toBe(true);
    await expect(beforeClose([PLAN], { confirm: true })).resolves.toEqual(CLOSED);
    expect(isTileFileDirty(PLAN)).toBe(true);
  });

  it("keeps the mark when a later check refuses the discarded close", async () => {
    setTileFileDirty(PLAN, true);
    const off = registerBeforeClose(() => ({ closed: false, reason: "cancelled", fix: "" }));
    try {
      const result = await beforeClose([PLAN], { ask: async () => true });
      expect(result.closed).toBe(false);
    } finally {
      off();
    }
    expect(isTileFileDirty(PLAN)).toBe(true);
  });

  it("asks once for every dirty tab a closing cell holds", async () => {
    useTileCellTabs.setState({
      byTeam: { "acme/core": new Map([[PLAN, { keys: [PLAN, HANDBOOK], active: PLAN }]]) },
    });
    setTileFileDirty(PLAN, true);
    setTileFileDirty(HANDBOOK, true);
    const ask = vi.fn(async () => false);
    await beforeClose([PLAN], { ask });
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Discard unsaved edits in 2 files?",
        running: ["plan.md", "team-handbook.md"],
      }),
    );
  });
});

describe("Close Others", () => {
  const SETUP = "doc:acme:core/guides/setup.md";

  it("reaches the guard with the other tabs' keys: asks about the dirty ones it closes only", async () => {
    // The kept tab is dirty too, but it isn't closing, so it is neither asked about nor cleared.
    setTileFileDirty(PLAN, true);
    setTileFileDirty(HANDBOOK, true);
    const ask = vi.fn(async () => false);
    const result = await beforeClose([PLAN, SETUP], { ask });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith({
      title: "Discard unsaved edits?",
      running: ["plan.md"],
      confirmLabel: "Discard",
    });
    expect(result).toMatchObject({ closed: false, reason: "unsavedEdits", files: ["plan.md"] });
    expect(isTileFileDirty(PLAN)).toBe(true);
    expect(isTileFileDirty(HANDBOOK)).toBe(true);
  });

  it("refuses with no asker, and a discard closes them all, keeping the kept tab's edits", async () => {
    setTileFileDirty(PLAN, true);
    setTileFileDirty(SETUP, true);
    setTileFileDirty(HANDBOOK, true);
    await expect(beforeClose([PLAN, SETUP])).resolves.toMatchObject({
      closed: false,
      files: ["plan.md", "setup.md"],
    });
    await expect(beforeClose([PLAN, SETUP], { ask: async () => true })).resolves.toEqual(CLOSED);
    // Each close drops its own tab's mark once it lands; the kept tab's is never touched.
    expect(isTileFileDirty(HANDBOOK)).toBe(true);
  });
});

describe("keep-alive", () => {
  it("never evicts a dirty file's hidden body", () => {
    const hidden = Array.from({ length: 15 }, (_, i) => `doc:acme:core/f${i}.md`);
    setTileFileDirty(hidden[0], true);
    const evicted = evictHidden({ hidden, cap: 10 });
    expect(evicted).not.toContain(hidden[0]);
    expect(evicted).toHaveLength(5);
  });
});

describe("a tile's dirty state", () => {
  it("is true while the tile or a tab of its cell is dirty, and is heard when it changes", () => {
    useTileCellTabs.setState({
      byTeam: { "acme/core": new Map([["cell-1", { keys: [PLAN, HANDBOOK], active: PLAN }]]) },
    });
    const heard: boolean[] = [];
    const off = subscribeTileDirty("cell-1", (d) => heard.push(d));
    setTileFileDirty(HANDBOOK, true);
    expect(isTileDirty("cell-1")).toBe(true);
    expect(isTileDirty(HANDBOOK)).toBe(true);
    expect(isTileDirty(PLAN)).toBe(false);
    setTileFileDirty(HANDBOOK, true);
    setTileFileDirty(HANDBOOK, false);
    off();
    setTileFileDirty(HANDBOOK, true);
    expect(heard).toEqual([true, false]);
  });

  it("marks and unmarks a closing tile", () => {
    setTileClosing(PLAN);
    expect(isTileClosing(PLAN)).toBe(true);
    setTileClosing(PLAN, false);
    expect(isTileClosing(PLAN)).toBe(false);
  });
});

describe("a file shown in the file area and in the tiles", () => {
  it("keeps each copy's mark: one going clean leaves the other unsaved", () => {
    setTileFileDirty(PLAN, true, "area");
    setTileFileDirty(PLAN, true, "tiles");
    setTileFileDirty(PLAN, false, "tiles");
    expect(isTileFileDirty(PLAN, "area")).toBe(true);
    expect(isTileFileDirty(PLAN, "tiles")).toBe(false);
    expect(isTileFileDirtyInAnyCopy(PLAN)).toBe(true);
    expect(isTileDirty(PLAN)).toBe(true);
  });

  it("asks only for the copy being closed", async () => {
    setTileFileDirty(PLAN, true, "area");
    const ask = vi.fn(async () => true);
    await expect(beforeClose([PLAN], { ask })).resolves.toEqual(CLOSED);
    expect(ask).not.toHaveBeenCalled();
    await expect(beforeClose([PLAN], { ask, inArea: true })).resolves.toEqual(CLOSED);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("carries a mark to the copy a tab moves to, keeping the target's own", () => {
    setTileFileDirty(PLAN, true, "area");
    carryTileFileDirty(PLAN, "area", "tiles");
    expect(isTileFileDirty(PLAN, "area")).toBe(false);
    expect(isTileFileDirty(PLAN, "tiles")).toBe(true);
    setTileFileDirty(PLAN, true, "area");
    carryTileFileDirty(PLAN, "area", "tiles");
    expect(isTileFileDirty(PLAN, "tiles")).toBe(true);
  });
});
