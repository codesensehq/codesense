// SPDX-License-Identifier: MIT
/**
 * A tile scope's tree (`selectScopeTileRoot`): a team key's is its foreground's, the very same
 * reference, so a host given a scope id draws what it drew given the team, and re-renders no
 * more. A workspace key names a workspace's own tree, which nothing draws yet.
 */
import "@/test/prefs-state-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { workspaceKey } from "@/shared/lib/workspace-key";

import { selectForegroundTileRoot, selectScopeTileRoot, useViewerStore } from "./viewer-store";

const TEAM = "acme:default";
const ws = (id: string) => ({
  id,
  kind: "generic" as const,
  cwd: `/${id}`,
  status: "ready" as const,
});
const TWO_TILES = {
  kind: "split" as const,
  axis: "row" as const,
  children: [
    { kind: "leaf" as const, id: "w1" },
    { kind: "leaf" as const, id: "w2" },
  ],
  sizes: [50, 50],
};

beforeEach(() => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { root: TWO_TILES } },
    foregroundLayoutByRail: {},
    trayMode: {},
  } as never);
});

describe("selectScopeTileRoot", () => {
  it("a team key's tree is its foreground's, the same reference", () => {
    const s = useViewerStore.getState();
    const root = selectScopeTileRoot(s, TEAM);
    expect(root).not.toBeNull();
    expect(root).toBe(selectForegroundTileRoot(s, TEAM));
  });

  it("holds the reference across reads of unchanged state and changes it when the tree does", () => {
    const first = selectScopeTileRoot(useViewerStore.getState(), TEAM);
    // An unrelated change: a new state object, the same tree.
    useViewerStore.setState({ rightPaneOpen: !useViewerStore.getState().rightPaneOpen });
    expect(selectScopeTileRoot(useViewerStore.getState(), TEAM)).toBe(first);
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { root: { ...TWO_TILES, sizes: [30, 70] } } },
    } as never);
    expect(selectScopeTileRoot(useViewerStore.getState(), TEAM)).not.toBe(first);
  });

  it("a workspace key draws no tree yet", () => {
    const id = workspaceKey(TEAM, ws("w1"));
    expect(selectScopeTileRoot(useViewerStore.getState(), id)).toBeNull();
  });
});
