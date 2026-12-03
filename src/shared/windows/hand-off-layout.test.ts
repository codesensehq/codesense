// SPDX-License-Identifier: MIT
/**
 * A workspace or group file's side of an open in a new window (`hand-off-layout.ts`): the late
 * dirty re-check covers every tile of the file, as the up-front check in Rust does, not just the
 * tiles the caller's foreground shows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  foreground: null as unknown,
  head: null as unknown,
  readFails: false,
  busy: new Set<string>(),
  groupRead: vi.fn(),
}));

vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: { getState: () => ({ workspaces: { "acme:docs": {} } }) },
  activeRailKey: () => null,
  selectForegroundTileRoot: () => world.foreground,
}));
vi.mock("@/shared/stores/layout-store-client", () => ({
  layoutFileRef: async () => ({ org: "acme", file: { owner: "group", id: "fg-home" } }),
}));
vi.mock("@/tauri/commands", () => ({ groupRead: world.groupRead }));
vi.mock("./hand-off-tile", () => ({ tileBusy: (tile: string) => world.busy.has(tile) }));
vi.mock("@/shared/lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { layoutHandOff } from "./hand-off-layout";

const HOME = { kind: "layout", team: "acme", id: "fg-home" } as const;
const leaf = (id: string, tabs?: string[]) => ({ kind: "leaf", id, workspaceId: id, tabs });

beforeEach(() => {
  world.busy.clear();
  world.foreground = { kind: "leaf", id: "cell-1" };
  world.head = { rev: 3, tree: leaf("cell-1") };
  world.readFails = false;
  world.groupRead.mockReset();
  world.groupRead.mockImplementation(async () => {
    if (world.readFails) throw new Error("flag off");
    return world.head;
  });
});

describe("layoutHandOff late re-check", () => {
  it("lets the file go when no tile of it is busy", async () => {
    expect(await layoutHandOff().letGo(HOME)).toBe(true);
  });

  it("keeps the file on a busy tile the foreground shows", async () => {
    world.busy.add("cell-1");
    expect(await layoutHandOff().letGo(HOME)).toBe("dirty");
  });

  it("keeps the file on a busy tab behind a cell's front tab", async () => {
    world.head = {
      rev: 3,
      tree: {
        kind: "split",
        axis: "row",
        sizes: [50, 50],
        children: [leaf("cell-1", ["a", "b"]), leaf("cell-2")],
      },
    };
    world.busy.add("b");
    expect(await layoutHandOff().letGo(HOME)).toBe("dirty");
  });

  it("keeps the file on a busy cell the foreground does not show", async () => {
    world.head = {
      rev: 3,
      tree: {
        kind: "split",
        axis: "row",
        sizes: [50, 50],
        children: [leaf("cell-1"), leaf("cell-2")],
      },
    };
    world.busy.add("cell-2");
    expect(await layoutHandOff().letGo(HOME)).toBe("dirty");
  });

  it("falls back to the foreground's tiles when the file cannot be read", async () => {
    world.readFails = true;
    expect(await layoutHandOff().letGo(HOME)).toBe(true);
    world.busy.add("cell-1");
    expect(await layoutHandOff().letGo(HOME)).toBe("dirty");
  });

  it("lets go at once when no foreground shows the file", async () => {
    const other = { kind: "layout", team: "acme", id: "fg-other" } as const;
    world.busy.add("cell-1");
    expect(await layoutHandOff().letGo(other)).toBe(true);
    expect(world.groupRead).not.toHaveBeenCalled();
  });
});
