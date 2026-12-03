// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { PIN_EDGE_BAND_PX, pinEdgeBand, pinEdgeZoneAt } from "./pin-edge-zone";

const WINDOW = { left: 0, top: 0, width: 1000, height: 600 };
const ON = { drag: "tile", tilesOn: true } as const;

describe("pinEdgeZoneAt", () => {
  it("is the window's right edge band, the pinned bar's width", () => {
    expect(pinEdgeBand(WINDOW)).toEqual({
      left: 1000 - PIN_EDGE_BAND_PX,
      top: 0,
      width: PIN_EDGE_BAND_PX,
      height: 600,
    });
  });

  it("offers a tile dragged into the band the pin", () => {
    expect(pinEdgeZoneAt({ x: 990, y: 300 }, WINDOW, ON)).toBe("pin");
    expect(pinEdgeZoneAt({ x: 1000 - PIN_EDGE_BAND_PX, y: 0 }, WINDOW, ON)).toBe("pin");
  });

  it("is nothing until the pointer reaches the band", () => {
    expect(pinEdgeZoneAt({ x: 1000 - PIN_EDGE_BAND_PX - 1, y: 300 }, WINDOW, ON)).toBeNull();
    expect(pinEdgeZoneAt({ x: 990, y: 600 }, WINDOW, ON)).toBeNull();
    expect(pinEdgeZoneAt({ x: 1000, y: 300 }, WINDOW, ON)).toBeNull();
  });

  it("refuses a tab in the band: only a tile is pinned", () => {
    expect(pinEdgeZoneAt({ x: 990, y: 300 }, WINDOW, { drag: "tab", tilesOn: true })).toBe(
      "refused",
    );
  });

  it("is nothing with the tiles flag off", () => {
    expect(pinEdgeZoneAt({ x: 990, y: 300 }, WINDOW, { drag: "tile", tilesOn: false })).toBeNull();
    expect(pinEdgeZoneAt({ x: 990, y: 300 }, WINDOW, { drag: "tab", tilesOn: false })).toBeNull();
  });
});
