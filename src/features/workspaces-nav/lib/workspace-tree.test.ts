// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { memorableNameFromString } from "@/features/viewer/lib/memorable-name";
import { useTileGroupNames } from "@/features/viewer/lib/tile-group-names";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { AgentSessionRow } from "@/tauri/commands";

import { resetStoredLayoutsForTests, useStoredLayouts } from "./stored-layouts";
import { placeAgentsInGroups, useWorkspaceTrees, type GroupNode } from "./workspace-tree";

const TEAM = "org:team";

const agent = (n: number, sessionId: string | null = `term-tab-${n}`): AgentSessionRow =>
  ({ handle: `agent-${n}`, sessionId, alive: true }) as unknown as AgentSessionRow;

const group = (id: string, keys: string[]): GroupNode => ({
  id,
  name: id,
  minimized: false,
  active: keys[0],
  tiles: keys.map((key) => ({ key, name: key })),
});

describe("placeAgentsInGroups", () => {
  it("puts each agent in the tile of its session, in that tile's group", () => {
    const placed = placeAgentsInGroups(
      [group("g1", ["term-tab-1", "doc:a"]), group("g2", ["term-tab-2"])],
      [agent(1), agent(2)],
    );
    expect(placed).toHaveLength(2);
    expect(placed[0].tiles.map((t) => [t.key, t.agent?.handle])).toEqual([
      ["term-tab-1", "agent-1"],
      ["doc:a", undefined],
    ]);
    expect(placed[1].tiles[0].agent?.handle).toBe("agent-2");
  });

  it("gives an agent no group holds a group of its own, never a flat row", () => {
    const placed = placeAgentsInGroups([group("g1", ["doc:a"])], [agent(1), agent(2, null)]);
    expect(placed).toHaveLength(3);
    const lone = placed.slice(1);
    expect(lone.map((g) => g.tiles.map((t) => t.agent?.handle))).toEqual([
      ["agent-1"],
      ["agent-2"],
    ]);
    expect(new Set(placed.map((g) => g.name)).size).toBe(3);
    expect(lone.every((g) => g.name.length > 0 && g.id === "")).toBe(true);
  });

  it("lists eight agents with no group holding them as eight groups", () => {
    const eight = Array.from({ length: 8 }, (_, i) => agent(i + 1));
    const placed = placeAgentsInGroups([], eight);
    expect(placed).toHaveLength(8);
    expect(new Set(placed.map((g) => g.name)).size).toBe(8);
  });
});

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const tree: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [1, 1, 1],
  children: [leaf("ws-1"), leaf("tile-a"), leaf("tile-b")],
} as MosaicNode;

describe("useWorkspaceTrees", () => {
  beforeEach(() => {
    resetStoredLayoutsForTests();
    useTileGroupNames.setState({ byScope: {} });
  });

  const rows = [
    { id: "ws-1", name: "Fix login bug", open: false, storyId: "story-1", kind: "story" },
  ];

  it("shows a loading layout, not 'No tiles', until the workspace's file is read", () => {
    const { result } = renderHook(() => useWorkspaceTrees(TEAM, rows));
    expect(result.current.get("ws-1")).toMatchObject({ groups: [], layout: "loading" });
  });

  it("reports an unreadable file as an error", () => {
    const { result } = renderHook(() => useWorkspaceTrees(TEAM, rows));
    const key = result.current.get("ws-1")!.fileKey!;
    act(() => useStoredLayouts.setState({ byKey: { [key]: { status: "error" } } }));
    expect(result.current.get("ws-1")).toMatchObject({ groups: [], layout: "error" });
  });

  it("reads the groups and their saved tabs from the workspace's own file", () => {
    const { result } = renderHook(() => useWorkspaceTrees(TEAM, rows));
    const key = result.current.get("ws-1")!.fileKey!;
    act(() =>
      useStoredLayouts.setState({
        byKey: {
          [key]: {
            status: "ready",
            tree,
            tabs: new Map([["tile-a", { tabs: ["doc:x", "doc:y"], active: "doc:y" }]]),
            minimized: [],
          },
        },
      }),
    );
    const read = result.current.get("ws-1")!;
    expect(read.layout).toBe("ready");
    expect(read.groups.map((g) => g.tiles.length)).toEqual([2, 1]);
    expect(read.groups[0].active).toBe("doc:y");
  });

  it("says a workspace whose file holds only its own tile has no tiles", () => {
    const { result } = renderHook(() => useWorkspaceTrees(TEAM, rows));
    const key = result.current.get("ws-1")!.fileKey!;
    act(() =>
      useStoredLayouts.setState({
        byKey: { [key]: { status: "ready", tree: leaf("ws-1"), tabs: new Map(), minimized: [] } },
      }),
    );
    expect(result.current.get("ws-1")).toMatchObject({ groups: [], layout: "ready" });
  });

  it("names a group nobody named by the default name, and a rename wins", () => {
    const { result } = renderHook(() => useWorkspaceTrees(TEAM, rows));
    const key = result.current.get("ws-1")!.fileKey!;
    act(() => {
      useTileGroupNames.getState().set(key, "tile-b", "Review");
      useStoredLayouts.setState({
        byKey: { [key]: { status: "ready", tree, tabs: new Map(), minimized: [] } },
      });
    });
    const names = result.current.get("ws-1")!.groups.map((g) => g.name);
    expect(names[1]).toBe("Review");
    expect(names[0]).toBe(memorableNameFromString("tile-a"));
  });
});
