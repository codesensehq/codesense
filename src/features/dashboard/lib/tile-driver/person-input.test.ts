// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { personActiveIn, watchPersonInput } from "./person-input";

/** A fresh document, so each case's watcher hears only its own input. */
function page() {
  const doc = document.implementation.createHTMLDocument("tile");
  doc.body.innerHTML = `<div id="tile"><input id="field" /></div><div id="other"><button>x</button></div>`;
  // jsdom cannot mint trusted events: this page counts the events a test marks as the person's.
  watchPersonInput(doc, (event) => (event as Event & { person?: boolean }).person === true);
  const tile = doc.getElementById("tile")!;
  const fire = (el: Element, type: string, person = true) => {
    const event = new Event(type, { bubbles: true }) as Event & { person?: boolean };
    event.person = person;
    el.dispatchEvent(event);
  };
  return { doc, tile, fire };
}

describe("the person's hand in a tile", () => {
  afterEach(() => vi.useRealTimers());

  it("counts their scroll, typing or click in the tile for 2 s", () => {
    vi.useFakeTimers({ now: 10_000 });
    const { doc, tile, fire } = page();
    expect(personActiveIn(tile)).toBe(false);
    for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
      vi.setSystemTime(10_000);
      fire(doc.getElementById("field")!, type);
      expect(personActiveIn(tile)).toBe(true);
      vi.setSystemTime(11_999);
      expect(personActiveIn(tile)).toBe(true);
      vi.setSystemTime(12_000);
      expect(personActiveIn(tile)).toBe(false);
    }
  });

  it("ignores input in another tile and the driver's own events", () => {
    vi.useFakeTimers({ now: 10_000 });
    const { doc, tile, fire } = page();
    fire(doc.querySelector("#other button")!, "pointerdown");
    expect(personActiveIn(tile)).toBe(false);
    fire(doc.getElementById("field")!, "keydown", false);
    expect(personActiveIn(tile)).toBe(false);
    expect(personActiveIn(doc.getElementById("other")!)).toBe(true);
  });

  it("watches a document once, however often it is asked", () => {
    vi.useFakeTimers({ now: 10_000 });
    const { doc, tile, fire } = page();
    const added = vi.spyOn(doc, "addEventListener");
    watchPersonInput(doc);
    expect(added).not.toHaveBeenCalled();
    fire(doc.getElementById("field")!, "wheel");
    expect(personActiveIn(tile)).toBe(true);
  });
});
