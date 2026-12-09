// SPDX-License-Identifier: MIT
/**
 * Expand, full width and full height: the store toggles one cell per team, one way at a time,
 * a tile host given the zoom keeps every body mounted (full width hides only the tiles in its
 * row), Esc restores only from a group's chrome, and with the tiles flag off ⇧⌘M is not claimed.
 * No chip says what is hidden (SV-TW-331): the group header's box alone shows the state.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isExpandEscapeTarget } from "@/features/viewer/lib/tile-expand-escape";
import { toggleTileExpand } from "@/features/viewer/lib/tile-key-actions";
import { findLeafPath } from "@/shared/tiling/mosaic-tree";
import { useTileExpand } from "@/shared/stores/tile-expand";
import { TileHost } from "@/shared/tiling/tile-host";
import { tileViewZoomOf } from "@/shared/tiling/tile-view-zoom";
import {
  bodyCounts,
  FakeBody,
  FakeObserver,
  leaf,
  row,
  split,
  stubTileMeasure,
  type TestBox,
} from "@/shared/tiling/tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

const TEAM = "org/team";
const boxes = new Map<string, TestBox>();
const counts = bodyCounts();

beforeEach(() => {
  stubTileMeasure(boxes, () => ({ x: 0, y: 0, width: 800, height: 600 }));
  useTileExpand.setState({ byTeam: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe("expand", () => {
  it("toggles one cell per team and restores", () => {
    const { toggle } = useTileExpand.getState();
    toggle(TEAM, "a");
    expect(useTileExpand.getState().byTeam[TEAM]).toEqual({ cell: "a", mode: "fill" });
    toggle(TEAM, "b");
    expect(useTileExpand.getState().byTeam[TEAM]).toEqual({ cell: "b", mode: "fill" });
    // Another way for the same cell switches to it; the same way again restores.
    toggle(TEAM, "b", "width");
    expect(useTileExpand.getState().byTeam[TEAM]).toEqual({ cell: "b", mode: "width" });
    toggle(TEAM, "b", "width");
    expect(useTileExpand.getState().byTeam).toEqual({});
  });

  it("keeps every tile mounted while one fills the area", () => {
    const tree = row("a", "b", "c");
    counts.reset();
    const host = (zoomPath: number[] | null) => (
      <TileHost
        node={tree}
        zoomPath={zoomPath}
        renderBody={(key, context) => <FakeBody tileKey={key} context={context} counts={counts} />}
        onSizesCommit={() => {}}
      />
    );
    const view = render(host(null));
    const mounts = { ...counts.mounts };
    act(() => view.rerender(host(findLeafPath(tree, "b"))));
    expect(counts.mounts).toEqual(mounts);
    for (const key of ["a", "b", "c"]) {
      expect(document.querySelector(`[data-tile-body="${key}"]`)).not.toBeNull();
    }
    expect(FakeObserver.made.length).toBeGreaterThan(0);
  });

  it("full width hides the tiles in its row only, every body still mounted", () => {
    const tree = split("column", [row("a", "b"), leaf("c")]);
    counts.reset();
    const host = (zoom: { path: number[]; from: number } | null) => (
      <TileHost
        node={tree}
        zoomPath={zoom?.path ?? null}
        zoomFrom={zoom?.from ?? 0}
        renderBody={(key, context) => <FakeBody tileKey={key} context={context} counts={counts} />}
        onSizesCommit={() => {}}
      />
    );
    const view = render(host(null));
    const mounts = { ...counts.mounts };
    act(() => view.rerender(host(tileViewZoomOf(tree, "a", "width"))));
    expect(counts.mounts).toEqual(mounts);
    const shown = (key: string) =>
      document.querySelector(`[data-tile-body="${key}"]`)?.getAttribute("data-tile-shown");
    expect([shown("a"), shown("b"), shown("c")]).toEqual(["true", "false", "true"]);
  });

  it("Esc is the expand's only on a group header or a tab bar, not in a body", () => {
    document.body.innerHTML =
      '<div data-tile-group-header><button id="h"></button></div><div role="tablist"><i id="t"></i></div><div id="body"></div>';
    expect(isExpandEscapeTarget(document.getElementById("h"))).toBe(true);
    expect(isExpandEscapeTarget(document.getElementById("t"))).toBe(true);
    expect(isExpandEscapeTarget(document.getElementById("body"))).toBe(false);
  });

  it("with the flag off the key is not claimed", () => {
    expect(toggleTileExpand()).toBe(false);
    expect(useTileExpand.getState().byTeam).toEqual({});
  });
});
