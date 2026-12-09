// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));

import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  nextSlots,
  publishStripOrder,
  resetStripSlotsForTests,
  syncStripSlots,
  moveSlot,
} from "./strip-slots-store";

beforeEach(() => {
  flag.on = true;
  resetStripSlotsForTests();
  useViewerStore.setState({ trayOrderByTeam: {}, trayFullOrderByTeam: {} });
});

describe("the strip's slots", () => {
  it("numbers the open items in open order", () => {
    expect(nextSlots([], ["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("keeps a closed item's slot empty, so the next one keeps its number", () => {
    expect(nextSlots(["a", "b", "c"], ["a", "c"])).toEqual(["a", null, "c"]);
  });

  it("gives the next item opened the lowest empty slot", () => {
    expect(nextSlots(["a", null, "c"], ["a", "c", "d"])).toEqual(["a", "d", "c"]);
    expect(nextSlots(["a", null, "c", null], ["a", "c", "d", "e"])).toEqual(["a", "d", "c", "e"]);
  });

  it("drops empty slots at the end, and returns the same slots when nothing changed", () => {
    expect(nextSlots(["a", "b", "c"], ["a"])).toEqual(["a"]);
    const slots = ["a", null, "c"];
    expect(nextSlots(slots, ["c", "a"])).toBe(slots);
  });

  it("keeps each strip's slots apart, and a reopened window renumbers from 1", () => {
    syncStripSlots("t1", ["a", "b", "c"]);
    expect(syncStripSlots("t1", ["a", "c"])).toEqual(["a", null, "c"]);
    expect(syncStripSlots("t2", ["x"])).toEqual(["x"]);
    resetStripSlotsForTests();
    expect(syncStripSlots("t1", ["a", "c"])).toEqual(["a", "c"]);
  });

  it("gives the same answer when asked twice in one render", () => {
    syncStripSlots("t1", ["a", "b"]);
    const first = syncStripSlots("t1", ["b"]);
    expect(syncStripSlots("t1", ["b"])).toBe(first);
  });
});

describe("publishing the slots to ⌘1…9", () => {
  it("with tiles on, ⌘N's order is the slots, an empty slot jumping nowhere", async () => {
    await publishStripOrder("t1", ["a", null, "c"]);
    const order = useViewerStore.getState().trayOrderByTeam.t1;
    expect(order).toEqual(["a", undefined, "c"]);
    // Index 1 is present but empty: a jump to it finds no workspace.
    expect(1 in order).toBe(true);
    expect(useViewerStore.getState().jumpToTrayIndex("t1", 1)).toBe(false);
  });

  it("with tiles off, writes nothing", async () => {
    flag.on = false;
    await publishStripOrder("t1", ["a"]);
    expect(useViewerStore.getState().trayOrderByTeam.t1).toBeUndefined();
    expect(useViewerStore.getState().trayFullOrderByTeam.t1).toBeUndefined();
  });

  it("publishes the open items as the full order, so closing the active one shows its neighbour", async () => {
    const ws = (id: string) => ({
      id,
      kind: "generic" as const,
      cwd: `/${id}`,
      status: "ready" as const,
    });
    useViewerStore.setState({
      workspaces: { t1: [ws("a"), ws("b"), ws("c")] },
      activeWorkspace: { t1: "b" },
    });
    await publishStripOrder("t1", syncStripSlots("t1", ["a", "c", "b"]));
    expect(useViewerStore.getState().trayFullOrderByTeam.t1).toEqual(["a", "c", "b"]);
    // "c" sits between "a" and "b" on the strip: closing it shows "b", its right-hand neighbour.
    useViewerStore.setState({ activeWorkspace: { t1: "c" } });
    useViewerStore.getState().closeWorkspace("t1", "c");
    expect(useViewerStore.getState().activeWorkspace.t1).toBe("b");
  });
});

describe("moveSlot", () => {
  it("moves an item before or after another, shifting the ones between", () => {
    expect(moveSlot(["a", "b", "c", "d"], "d", "b", "before")).toEqual(["a", "d", "b", "c"]);
    expect(moveSlot(["a", "b", "c", "d"], "a", "c", "after")).toEqual(["b", "c", "a", "d"]);
  });

  it("keeps empty slots where they are", () => {
    expect(moveSlot(["a", null, "b", "c"], "c", "a", "before")).toEqual(["c", null, "a", "b"]);
  });

  it("changes nothing when either holds no slot, or it is moved onto itself", () => {
    const prev = ["a", "b"] as const;
    expect(moveSlot(prev, "x", "a", "before")).toBe(prev);
    expect(moveSlot(prev, "a", "x", "after")).toBe(prev);
    expect(moveSlot(prev, "a", "a", "after")).toBe(prev);
  });
});
