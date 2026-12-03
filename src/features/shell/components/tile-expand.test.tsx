// SPDX-License-Identifier: MIT
/**
 * Expand: the store toggles one cell per team, the chip says what is hidden and restores, a
 * tile host given the expanded cell's path keeps every body mounted, and with the tiles flag off
 * ⇧⌘M is left to today's zoom.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toggleTileExpand } from "@/features/viewer/lib/tile-key-actions";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { findLeafPath } from "@/shared/tiling/mosaic-tree";
import { useTileExpand } from "@/shared/stores/tile-expand";
import { TileHost } from "@/shared/tiling/tile-host";
import {
  bodyCounts,
  FakeBody,
  FakeObserver,
  row,
  stubTileMeasure,
  type TestBox,
} from "@/shared/tiling/tile-host.test-util";

import { isExpandEscapeTarget, TileExpandChip } from "./tile-expand-chip";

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
    expect(useTileExpand.getState().byTeam[TEAM]).toBe("a");
    toggle(TEAM, "b");
    expect(useTileExpand.getState().byTeam[TEAM]).toBe("b");
    toggle(TEAM, "b");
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

  it("the chip reads the hidden count, announces politely and restores on click", () => {
    useTileExpand.getState().toggle(TEAM, "a");
    render(<TileExpandChip teamKey={TEAM} name="Build" hidden={2} />);
    const chip = screen.getByRole("button", {
      name: `Expanded · 2 hidden · ${formatKeystrokeDisplay("CmdOrCtrl+Shift+M")}`,
    });
    expect(screen.getByRole("status")).toHaveTextContent("Expanded Build, 2 tiles hidden");
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    fireEvent.click(chip);
    expect(useTileExpand.getState().byTeam).toEqual({});
  });

  it("Esc is the expand's only on the chip or a tab bar, not in a body", () => {
    document.body.innerHTML =
      '<button data-tile-expand-chip></button><div role="tablist"><i id="t"></i></div><div id="body"></div>';
    expect(isExpandEscapeTarget(document.querySelector("[data-tile-expand-chip]"))).toBe(true);
    expect(isExpandEscapeTarget(document.getElementById("t"))).toBe(true);
    expect(isExpandEscapeTarget(document.getElementById("body"))).toBe(false);
  });

  it("with the flag off the key is not claimed", () => {
    expect(toggleTileExpand()).toBe(false);
    expect(useTileExpand.getState().byTeam).toEqual({});
  });
});
