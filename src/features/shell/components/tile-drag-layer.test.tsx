// SPDX-License-Identifier: MIT
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { setTileDragView, type TileDragView } from "@/features/viewer/lib/tile-drag-state";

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

  it("draws the zones of the tile under the pointer from the kit's bands, the live one labelled", () => {
    const { container } = render(<TileDragLayer />);
    act(() => setTileDragView(VIEW));
    // The disabled left is not drawn; the others are, over tile b only.
    expect(zones(container).map((z) => z.dataset.dropZone)).toEqual([
      "right",
      "top",
      "bottom",
      "center",
    ]);
    const right = container.querySelector<HTMLElement>('[data-drop-zone="right"]')!;
    expect(right.dataset.live).toBe("true");
    expect(right.textContent).toBe("Split right");
    expect(right.style).toMatchObject({
      left: "1000px",
      top: "0px",
      width: "200px",
      height: "400px",
    });
    const centre = container.querySelector<HTMLElement>('[data-drop-zone="center"]')!;
    expect(centre.dataset.live).toBe("false");
    expect(centre.textContent).toBe("");
    expect(centre.style).toMatchObject({ left: "600px", top: "100px", width: "400px" });
  });

  it("follows the pointer with a ghost naming what is dragged, and takes no pointer input", () => {
    const { container } = render(<TileDragLayer />);
    act(() => setTileDragView({ ...VIEW, zone: null }));
    expect(zones(container)).toHaveLength(0);
    const ghost = container.querySelector<HTMLElement>("[data-tile-drag-ghost]")!;
    expect(ghost.textContent).toBe("notes.md");
    expect(ghost.style).toMatchObject({ left: "512px", top: "212px" });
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
