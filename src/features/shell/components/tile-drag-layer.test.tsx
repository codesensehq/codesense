// SPDX-License-Identifier: MIT
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { setTileDragView, type TileDragView } from "@/features/viewer/lib/tile-drag-state";
import type { TileDropSide, ZoneAction } from "@/shared/tiling/zones";

import { TileDragLayer } from "./tile-drag-layer";

const VIEW: TileDragView = {
  source: { kind: "tab", cell: "a", key: "doc:acme:core/notes.md" },
  name: "notes.md",
  point: { x: 500, y: 200 },
  tiles: [
    { id: "a", rect: { left: 0, top: 0, width: 400, height: 400 } },
    { id: "b", rect: { left: 400, top: 0, width: 800, height: 400 }, disabledSides: ["left"] },
  ],
  zone: { tileId: "b", side: "right", action: "split" },
  gap: null,
};

const zones = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-drop-zone]")];

afterEach(() => act(() => setTileDragView(null)));

describe("TileDragLayer", () => {
  it("draws nothing with no drag live", () => {
    const { container } = render(<TileDragLayer />);
    expect(container.firstChild).toBeNull();
  });

  it("draws the tile's other zones from the kit's bands, dimmed, and the live one as where it lands", () => {
    const { container } = render(<TileDragLayer />);
    act(() => setTileDragView(VIEW));
    // The disabled left is not drawn; the others are, over tile b only, the live one last.
    expect(zones(container).map((z) => z.dataset.dropZone)).toEqual([
      "top",
      "bottom",
      "center",
      "right",
    ]);
    // The live right is the right half of tile b, labelled, not its quarter band.
    const right = container.querySelector<HTMLElement>('[data-drop-zone="right"]')!;
    expect(right.dataset.live).toBe("true");
    expect(right.dataset.dropLanding).toBe("");
    expect(right.textContent).toBe("Split right");
    expect(right.style).toMatchObject({
      left: "800px",
      top: "0px",
      width: "400px",
      height: "400px",
    });
    // The others keep their bands: where to aim.
    const centre = container.querySelector<HTMLElement>('[data-drop-zone="center"]')!;
    expect(centre.dataset.live).toBe("false");
    expect(centre.dataset.dropLanding).toBeUndefined();
    expect(centre.textContent).toBe("");
    expect(centre.style).toMatchObject({ left: "600px", top: "100px", width: "400px" });
    const top = container.querySelector<HTMLElement>('[data-drop-zone="top"]')!;
    expect(top.style).toMatchObject({ left: "600px", top: "0px", width: "400px", height: "100px" });
  });

  describe("the live zone's preview is the space the drop takes", () => {
    // Tile a: 400 × 400 at the origin, every side offered.
    const on = (side: TileDropSide, action: ZoneAction = "split"): TileDragView => ({
      ...VIEW,
      zone: { tileId: "a", side, action },
    });
    const landing = (root: HTMLElement) => root.querySelector<HTMLElement>("[data-drop-landing]")!;

    it.each([
      ["left", "border-l-accent"],
      ["bottom", "border-b-accent"],
      ["center", "border-accent"],
    ] as const)("%s: a 12%% accent overlay with the 2 px accent line on its edge", (side, edge) => {
      const { container } = render(<TileDragLayer />);
      act(() => setTileDragView(on(side)));
      const el = landing(container);
      expect(el.className).toContain("bg-accent/[0.12]");
      expect(el.className).toContain("border-2");
      expect(el.className).toContain(edge);
    });
    const box = (el: HTMLElement) => ({
      left: el.style.left,
      top: el.style.top,
      width: el.style.width,
      height: el.style.height,
    });

    it.each([
      ["left", { left: "0px", top: "0px", width: "200px", height: "400px" }, "Split left"],
      ["right", { left: "200px", top: "0px", width: "200px", height: "400px" }, "Split right"],
      ["top", { left: "0px", top: "0px", width: "400px", height: "200px" }, "Split up"],
      ["bottom", { left: "0px", top: "200px", width: "400px", height: "200px" }, "Split down"],
    ] as const)("outlines the %s half of the tile for a split", (side, rect, label) => {
      const { container } = render(<TileDragLayer />);
      act(() => setTileDragView(on(side)));
      const el = landing(container);
      expect(el.dataset.dropZone).toBe(side);
      expect(el.dataset.live).toBe("true");
      expect(box(el)).toEqual(rect);
      expect(el.textContent).toBe(label);
    });

    it("outlines the whole tile for a tab joining it", () => {
      const { container } = render(<TileDragLayer />);
      act(() => setTileDragView(on("center", "join")));
      const el = landing(container);
      expect(box(el)).toEqual({ left: "0px", top: "0px", width: "400px", height: "400px" });
      expect(el.textContent).toBe("Join as tab");
    });

    it("outlines the whole tile for a tile swapping with it", () => {
      const { container } = render(<TileDragLayer />);
      act(() => setTileDragView(on("center", "swap")));
      const el = landing(container);
      expect(box(el)).toEqual({ left: "0px", top: "0px", width: "400px", height: "400px" });
      expect(el.textContent).toBe("Swap");
    });

    it("is one element across zones, so it slides, and cuts with Reduce Motion on", () => {
      const { container } = render(<TileDragLayer />);
      act(() => setTileDragView(on("left")));
      const first = landing(container);
      expect(first.className).toContain("transition-[left,top,width,height]");
      expect(first.className).toContain("motion-reduce:transition-none");
      act(() => setTileDragView(on("bottom")));
      expect(landing(container)).toBe(first);
      expect(box(first)).toEqual({ left: "0px", top: "200px", width: "400px", height: "200px" });
      // Into another tile too.
      act(() => setTileDragView(VIEW));
      expect(landing(container)).toBe(first);
      expect(box(first)).toEqual({ left: "800px", top: "0px", width: "400px", height: "400px" });
    });

    it("draws no landing with no zone under the pointer", () => {
      const { container } = render(<TileDragLayer />);
      act(() => setTileDragView({ ...VIEW, zone: null }));
      expect(container.querySelector("[data-drop-landing]")).toBeNull();
    });
  });

  it("follows the pointer with a ghost naming what is dragged, and takes no pointer input", () => {
    const { container } = render(<TileDragLayer />);
    act(() => setTileDragView({ ...VIEW, zone: null }));
    expect(zones(container)).toHaveLength(0);
    const ghost = container.querySelector<HTMLElement>("[data-tile-drag-ghost]")!;
    expect(ghost.textContent).toBe("notes.md");
    expect(ghost.style).toMatchObject({ left: "512px", top: "212px" });
    // The tab's face, 80% opaque, with the move cursor.
    expect(ghost.className).toContain("opacity-80");
    expect(ghost.className).toContain("cursor-move");
    expect(container.querySelector("[data-tile-drag-layer]")!.className).toContain(
      "pointer-events-none",
    );
  });

  describe("the pinned edge", () => {
    const EDGE = { left: 1168, top: 0, width: 32, height: 400 };
    const pinZone = (root: HTMLElement) => root.querySelector<HTMLElement>("[data-pin-edge-zone]");

    it("draws no pin zone when the drag offers none", () => {
      const { container } = render(<TileDragLayer />);
      act(() => setTileDragView(VIEW));
      expect(pinZone(container)).toBeNull();
    });

    it("draws the offered edge dimmed and unlabelled until the pointer reaches it", () => {
      const { container } = render(<TileDragLayer />);
      act(() =>
        setTileDragView({
          ...VIEW,
          pinEdge: { rect: EDGE, live: false, label: "Pin plan.md to the right edge" },
        }),
      );
      const zone = pinZone(container)!;
      expect(zone.dataset.live).toBe("false");
      expect(zone.textContent).toBe("");
      expect(zone.className).toContain("bg-accent/10");
      expect(zone.style).toMatchObject({
        left: "1168px",
        top: "0px",
        width: "32px",
        height: "400px",
      });
    });

    it("lights the edge with what the drop does while the pointer is in it", () => {
      const { container } = render(<TileDragLayer />);
      act(() =>
        setTileDragView({
          ...VIEW,
          zone: null,
          pinEdge: { rect: EDGE, live: true, label: "Pin plan.md to the right edge" },
        }),
      );
      const zone = pinZone(container)!;
      expect(zone.dataset.live).toBe("true");
      expect(zone.className).toContain("bg-accent/30");
      expect(zone.getAttribute("title")).toBe("Pin plan.md to the right edge");
      expect(zone.textContent).toBe("Pin");
    });
  });
});
