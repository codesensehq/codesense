// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";

import { placeOf } from "./presence-places";

/** A tile group with two tabs, `doc:a` shown and `app:b` (an app tile's frame) behind it, and
 *  a hidden team holding its own copy of `doc:a`. */
function page() {
  document.body.innerHTML = `
    <div id="team">
      <div data-tile-body="doc:a" data-tile-shown="true">
        <div data-tile-frame="cell-1" class="cs-tile-frame">
          <div data-tile-bar>
            <div data-tile-tab="doc:a"><button role="tab">A</button></div>
            <div data-tile-tab="app:b"><button role="tab">B</button></div>
          </div>
          <div data-tile-content>text</div>
        </div>
      </div>
      <div data-tile-body="app:b" data-tile-shown="false">
        <div data-tile-frame="cell-1" class="cs-tile-frame">
          <div data-tile-bar><div data-tile-tab="app:b"><button role="tab">B</button></div></div>
          <iframe data-cs-frame-id="frame-9"></iframe>
        </div>
      </div>
    </div>
    <div id="hidden-team" style="display:none">
      <div data-tile-body="doc:z" data-tile-shown="true"><div data-tile-frame="cell-1"></div></div>
    </div>`;
}

describe("placeOf", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("a shown host tile draws in its frame", () => {
    page();
    const place = placeOf("doc:a");
    expect(place?.kind).toBe("tile");
    expect(
      place?.kind === "tile" &&
        place.frame.closest("[data-tile-body]")?.getAttribute("data-tile-body"),
    ).toBe("doc:a");
  });

  it("a frame behind another tab puts the face on that tab's pill, and nothing in the tile", () => {
    page();
    const place = placeOf("frame-9");
    expect(place?.kind).toBe("pill");
    // The pill in the shown tab's bar, not the hidden body's own bar.
    expect(place?.kind === "pill" && place.pill.dataset.tileTab).toBe("app:b");
    expect(
      place?.kind === "pill" &&
        place.pill.closest("[data-tile-body]")?.getAttribute("data-tile-body"),
    ).toBe("doc:a");
  });

  it("a tile once shown draws in its own frame", () => {
    page();
    document.querySelector<HTMLElement>('[data-tile-body="app:b"]')!.dataset.tileShown = "true";
    const place = placeOf("frame-9");
    expect(place?.kind).toBe("tile");
    expect(place?.kind === "tile" && place.frame.querySelector("iframe")).not.toBeNull();
  });

  it("a tab never shown yet, with no body, still gets the face on its pill", () => {
    page();
    document.querySelector('[data-tile-body="app:b"]')!.remove();
    expect(placeOf("app:b")?.kind).toBe("pill");
  });

  it("a hidden team's tile, a tile not on screen, or no tile draws nothing", () => {
    page();
    expect(placeOf("doc:z")).toBeNull();
    expect(placeOf("doc:elsewhere")).toBeNull();
    expect(placeOf(null)).toBeNull();
  });
});
