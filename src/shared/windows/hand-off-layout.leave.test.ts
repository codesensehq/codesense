// SPDX-License-Identifier: MIT
/**
 * On commit of an open in a new window, the window that showed the file leaves it
 * (`hand-off-layout.ts`): Home as well as a group, with the rail that left.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ railKey: null as string | null }));

vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: { getState: () => ({ workspaces: { "acme:docs": {} } }) },
  activeRailKey: () => world.railKey,
  selectForegroundTileRoot: () => null,
}));
vi.mock("@/shared/stores/layout-store-client", () => ({
  layoutFileRef: async () => ({ org: "acme", file: { owner: "group", id: "fg-shown" } }),
}));
vi.mock("@/tauri/commands", () => ({ groupRead: async () => null }));
vi.mock("./hand-off-tile", () => ({ tileBusy: () => false }));

import { layoutHandOff } from "./hand-off-layout";

const KEY = { kind: "layout", team: "acme", id: "fg-shown" } as const;
const OTHER = { kind: "layout", team: "acme", id: "fg-other" } as const;

beforeEach(() => {
  world.railKey = null;
});

describe("layoutHandOff leave", () => {
  it("leaves Home with a null rail", async () => {
    const leave = vi.fn();
    const side = layoutHandOff(leave);
    expect(await side.letGo(KEY)).toBe(true);
    side.committed?.(KEY);
    expect(leave).toHaveBeenCalledExactlyOnceWith("acme:docs", null);
  });

  it("leaves a group with its rail", async () => {
    world.railKey = "custom:g1";
    const leave = vi.fn();
    const side = layoutHandOff(leave);
    await side.letGo(KEY);
    side.committed?.(KEY);
    expect(leave).toHaveBeenCalledExactlyOnceWith("acme:docs", "custom:g1");
  });

  it("leaves nothing for a file this window does not show, or a satellite", async () => {
    const leave = vi.fn();
    const other = layoutHandOff(leave);
    await other.letGo(OTHER);
    other.committed?.(OTHER);
    expect(leave).not.toHaveBeenCalled();
    const satellite = layoutHandOff();
    await satellite.letGo(KEY);
    expect(() => satellite.committed?.(KEY)).not.toThrow();
  });
});
