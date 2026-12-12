// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { dropLandsOnTiles } from "./use-tile-area-file-drop";

function layerWith(child: HTMLElement): HTMLElement {
  const layer = document.createElement("section");
  layer.append(child);
  document.body.append(layer);
  vi.spyOn(layer, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 100,
    bottom: 100,
    width: 100,
    height: 100,
  } as DOMRect);
  return layer;
}
const hit = (el: Element | null) => vi.spyOn(document, "elementFromPoint").mockReturnValue(el);

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("dropLandsOnTiles", () => {
  it("takes a drop on a tile's own content", () => {
    const body = document.createElement("div");
    const layer = layerWith(body);
    hit(body);
    expect(dropLandsOnTiles({ x: 10, y: 10 }, layer)).toBe(true);
  });

  it("leaves a drop outside the tiles, or with no tiles drawn", () => {
    const layer = layerWith(document.createElement("div"));
    expect(dropLandsOnTiles({ x: 150, y: 10 }, layer)).toBe(false);
    expect(dropLandsOnTiles({ x: 10, y: 10 }, null)).toBe(false);
  });

  it("leaves a drop on a terminal, a text field or a page frame to that surface", () => {
    for (const make of [
      () => Object.assign(document.createElement("div"), { className: "xterm" }),
      () => document.createElement("textarea"),
      () => document.createElement("iframe"),
    ]) {
      const surface = make();
      const layer = layerWith(surface);
      hit(surface);
      expect(dropLandsOnTiles({ x: 10, y: 10 }, layer)).toBe(false);
      vi.restoreAllMocks();
    }
  });
});
