// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";

import {
  BOTTOM_SLOT_LANDMARK_ORDER,
  LANDMARK_ORDER,
  MAIN_RIGHT_SLOT_LANDMARK_ORDER,
  withFileAreaOnLeft,
  MAIN_SLOT_LANDMARK_ORDER,
  RIGHT_SLOT_LANDMARK_ORDER,
  RIGHT_SLOT_STOP,
  focusLandmark,
  focusedLandmarkStop,
  registerLandmark,
  registerLandmarkEntry,
  registerLandmarkPart,
  type LandmarkStop,
} from "./landmarks";

let unregisters: Array<() => void> = [];
afterEach(() => {
  for (const unregister of unregisters) unregister();
  unregisters = [];
  document.body.replaceChildren();
});

/** A region in `parent` registered as `stop`, holding one button. */
function region(stop: LandmarkStop, parent: HTMLElement = document.body): HTMLElement {
  const el = parent.appendChild(document.createElement("div"));
  el.dataset.stop = stop;
  el.appendChild(document.createElement("button")).textContent = stop;
  unregisters.push(registerLandmark(stop, el));
  return el;
}

const buttonOf = (el: HTMLElement) => el.querySelector("button") as HTMLButtonElement;
/** The stop holding focus. */
const at = () =>
  (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-stop]")?.dataset.stop;

describe("the F6 landmarks", () => {
  it("with the bottom slot's order, visits its strip, then its tiles, then the dock beside them", () => {
    region("dock");
    region("cli");
    region("tiles");
    region("strip");
    region("nav");
    region("dividers");
    const seen = [1, 2, 3, 4, 5].map(() => (focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER), at()));
    // No dividers stop, and no `cli` stop after the dock to land on the slot again.
    expect(seen).toEqual(["nav", "strip", "tiles", "dock", "nav"]);
    // The classic order is unchanged: the tiles, their dividers, then the strip.
    expect([1, 2, 3].map(() => (focusLandmark(1), at()))).toEqual(["tiles", "dividers", "strip"]);
  });

  it("with main as the slot, visits main's strip, tiles and dividers, then the right edge, then the bottom and its dock", () => {
    region("dock");
    region("area:bottom");
    region("pinned-edge");
    region("dividers");
    region("tiles");
    region("strip");
    region("nav");
    region("title-bar");
    const seen = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(
      () => (focusLandmark(1, MAIN_SLOT_LANDMARK_ORDER), at()),
    );
    expect(seen).toEqual([
      "title-bar",
      "nav",
      "strip",
      "tiles",
      "dividers",
      "pinned-edge",
      "area:bottom",
      "dock",
      "title-bar",
    ]);
    // Back again, the bottom before the right edge.
    const back = [1, 2, 3].map(() => (focusLandmark(-1, MAIN_SLOT_LANDMARK_ORDER), at()));
    expect(back).toEqual(["dock", "area:bottom", "pinned-edge"]);
  });

  it("visits the file area after main's tiles and dividers and before the right slot and the bottom, and skips it while hidden", () => {
    region("dock");
    region("area:bottom");
    region(RIGHT_SLOT_STOP);
    const fileArea = region("file-area");
    region("dividers");
    region("tiles");
    region("strip");
    region("nav");
    region("title-bar");
    const walk = () =>
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map(
        () => (focusLandmark(1, MAIN_RIGHT_SLOT_LANDMARK_ORDER), at()),
      );
    expect(walk()).toEqual([
      "title-bar",
      "nav",
      "strip",
      "tiles",
      "dividers",
      "file-area",
      "area:right",
      "area:bottom",
      "dock",
    ]);
    // The classic order places it after the dividers too.
    expect(LANDMARK_ORDER.indexOf("file-area")).toBe(LANDMARK_ORDER.indexOf("dividers") + 1);
    // Hidden (the area draws nothing), it is skipped both ways.
    fileArea.hidden = true;
    focusLandmark(1, MAIN_SLOT_LANDMARK_ORDER);
    const around = [1, 2].map(() => (focusLandmark(-1, MAIN_RIGHT_SLOT_LANDMARK_ORDER), at()));
    expect(around).not.toContain("file-area");
  });

  it("enters the file area at its shown tab, drawn in the top row outside it", () => {
    const area = region("file-area");
    unregisters.pop()?.();
    unregisters.push(
      registerLandmark("file-area", area, { entry: "[role=tab][aria-selected=true]" }),
    );
    const cell = document.body.appendChild(document.createElement("div"));
    const other = cell.appendChild(document.createElement("button"));
    other.setAttribute("role", "tab");
    other.setAttribute("aria-selected", "false");
    const shown = cell.appendChild(document.createElement("button"));
    shown.setAttribute("role", "tab");
    shown.setAttribute("aria-selected", "true");
    unregisters.push(registerLandmarkPart("file-area", cell));
    expect(focusLandmark(1)).toBe(true);
    expect(document.activeElement).toBe(shown);
    expect(focusedLandmarkStop()).toBe("file-area");
  });

  it("counts focus in a part drawn inside another stop's element as the part's stop", () => {
    const bar = region("title-bar");
    region("file-area");
    const cell = bar.appendChild(document.createElement("div"));
    const tab = cell.appendChild(document.createElement("button"));
    unregisters.push(registerLandmarkPart("file-area", cell));
    tab.focus();
    expect(focusedLandmarkStop()).toBe("file-area");
    buttonOf(bar).focus();
    expect(focusedLandmarkStop()).toBe("title-bar");
  });

  it("with the right slot, visits right after main and before the bottom, and back", () => {
    region("dock");
    region("tiles");
    region("workspace-header");
    region("strip");
    region("area:right");
    region("nav");
    region("title-bar");
    const seen = [1, 2, 3, 4, 5, 6, 7].map(
      () => (focusLandmark(1, RIGHT_SLOT_LANDMARK_ORDER), at()),
    );
    expect(seen).toEqual([
      "title-bar",
      "nav",
      "area:right",
      "strip",
      "workspace-header",
      "tiles",
      "dock",
    ]);
    const back = [1, 2, 3].map(() => (focusLandmark(-1, RIGHT_SLOT_LANDMARK_ORDER), at()));
    expect(back).toEqual(["tiles", "workspace-header", "strip"]);
  });

  it("with main a slot too, right takes the right edge's place: main, its dividers, right, then the bottom", () => {
    region("dock");
    region("area:bottom");
    region("area:right");
    region("dividers");
    region("tiles");
    region("strip");
    region("nav");
    region("title-bar");
    const seen = [1, 2, 3, 4, 5, 6, 7, 8].map(
      () => (focusLandmark(1, MAIN_RIGHT_SLOT_LANDMARK_ORDER), at()),
    );
    expect(seen).toEqual([
      "title-bar",
      "nav",
      "strip",
      "tiles",
      "dividers",
      "area:right",
      "area:bottom",
      "dock",
    ]);
  });

  it("enters a stop at its entry drawn outside it (a slot's label), and counts focus there as the stop's", () => {
    region("nav");
    const right = region("area:right");
    region("tiles");
    const label = document.body.appendChild(document.createElement("button"));
    label.textContent = "label";
    unregisters.push(registerLandmarkEntry("area:right", label));
    buttonOf(right).focus();
    focusLandmark(1, RIGHT_SLOT_LANDMARK_ORDER);
    focusLandmark(-1, RIGHT_SLOT_LANDMARK_ORDER);
    // The entry first, not where focus last was in the stop.
    expect(document.activeElement).toBe(label);
    expect(focusedLandmarkStop()).toBe("area:right");
    focusLandmark(1, RIGHT_SLOT_LANDMARK_ORDER);
    expect(at()).toBe("tiles");
  });

  it("keeps a stop whose element is hidden in the walk while its entry shows (a slot at rest)", () => {
    region("nav");
    region("area:right").hidden = true;
    region("tiles");
    const label = document.body.appendChild(document.createElement("button"));
    unregisters.push(registerLandmarkEntry("area:right", label));
    focusLandmark(1, RIGHT_SLOT_LANDMARK_ORDER);
    focusLandmark(1, RIGHT_SLOT_LANDMARK_ORDER);
    expect(document.activeElement).toBe(label);
    expect(focusedLandmarkStop()).toBe("area:right");
    focusLandmark(1, RIGHT_SLOT_LANDMARK_ORDER);
    expect(at()).toBe("tiles");
    // With neither shown, it is skipped.
    label.remove();
    focusLandmark(-1, RIGHT_SLOT_LANDMARK_ORDER);
    expect(at()).toBe("nav");
  });

  it("visits an area's own stop after the dividers, or after the tiles in an order without them", () => {
    region("dock");
    region("area:second");
    region("tiles");
    region("dividers");
    region("strip");
    const bottom = [1, 2, 3, 4].map(() => (focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER), at()));
    expect(bottom).toEqual(["strip", "tiles", "area:second", "dock"]);
    (document.activeElement as HTMLElement | null)?.blur();
    const classic = [1, 2, 3, 4].map(() => (focusLandmark(1), at()));
    expect(classic).toEqual(["tiles", "dividers", "area:second", "strip"]);
  });

  it("visits the stops in order whatever order they register in, wrapping at the ends", () => {
    region("cli");
    region("tiles");
    region("title-bar");
    region("nav");
    const seen = [1, 2, 3, 4, 5].map(() => (focusLandmark(1), at()));
    expect(seen).toEqual(["title-bar", "nav", "tiles", "cli", "title-bar"]);
  });

  it("goes back with ⇧F6, from outside every stop to the last", () => {
    region("title-bar");
    region("nav");
    region("tiles");
    const seen = [1, 2, 3, 4].map(() => (focusLandmark(-1), at()));
    expect(seen).toEqual(["tiles", "nav", "title-bar", "tiles"]);
  });

  it("skips a stop that is gone, hidden or inert, and a stop unregistered", () => {
    region("title-bar");
    region("nav").inert = true;
    region("tiles").hidden = true;
    region("strip").remove();
    const cli = region("cli");
    focusLandmark(1);
    focusLandmark(1);
    expect(at()).toBe("cli");
    unregisters.pop()?.();
    expect(cli.isConnected).toBe(true);
    focusLandmark(1);
    focusLandmark(1);
    expect(at()).toBe("title-bar");
  });

  it("skips a stop that takes no focus", () => {
    region("title-bar");
    const nav = region("nav");
    region("tiles");
    // As under `display: none`, where nothing focuses.
    nav.focus = () => {};
    buttonOf(nav).focus = () => {};
    focusLandmark(1);
    focusLandmark(1);
    expect(at()).toBe("tiles");
    focusLandmark(-1);
    expect(at()).toBe("title-bar");
  });

  it("returns to where focus last was in a stop, else focuses the stop itself", () => {
    const bar = region("title-bar");
    const tiles = region("tiles");
    buttonOf(tiles).focus();
    focusLandmark(1);
    expect(document.activeElement).toBe(bar);
    focusLandmark(1);
    expect(document.activeElement).toBe(buttonOf(tiles));
  });

  it("moves out of a stop nested in another, never back into the inner one", () => {
    region("title-bar");
    const cli = region("cli");
    const tiles = region("tiles", cli);
    buttonOf(cli).focus();
    buttonOf(tiles).focus();
    // From the tiles inside the CLI, F6 goes on to the CLI's own focus, not the tiles'.
    focusLandmark(1);
    expect(document.activeElement).toBe(buttonOf(cli));
    focusLandmark(-1);
    expect(document.activeElement).toBe(buttonOf(tiles));
  });

  it("never enters a stop at a focus that a stop registered since inside it holds", () => {
    region("title-bar");
    const cli = region("cli");
    // Focus lands in the tiles before they register as a stop of their own.
    const tiles = cli.appendChild(document.createElement("div"));
    tiles.dataset.stop = "tiles";
    tiles.appendChild(document.createElement("button")).textContent = "tiles";
    buttonOf(tiles).focus();
    unregisters.push(registerLandmark("tiles", tiles));
    focusLandmark(1);
    expect(document.activeElement).toBe(cli);
  });

  it("counts focus in a part drawn outside a stop as focus in that stop", () => {
    region("nav");
    region("tiles");
    region("cli");
    const part = document.body.appendChild(document.createElement("div"));
    const inPart = part.appendChild(document.createElement("button"));
    unregisters.push(registerLandmarkPart("tiles", part));
    inPart.focus();
    focusLandmark(1);
    expect(at()).toBe("cli");
    focusLandmark(-1);
    expect(document.activeElement).toBe(inPart);
    focusLandmark(-1);
    expect(at()).toBe("nav");
  });

  it("a stop of only some elements: the tiles' dividers, after the tiles", () => {
    region("nav");
    const tiles = region("tiles");
    const host = tiles.appendChild(document.createElement("div"));
    const divider = (n: number) => {
      const el = host.appendChild(document.createElement("div"));
      el.tabIndex = 0;
      el.dataset.tileDivider = "";
      el.textContent = `divider ${n}`;
      return el;
    };
    const [first, second] = [divider(1), divider(2)];
    unregisters.push(registerLandmark("dividers", host, { only: "[data-tile-divider]" }));
    region("cli");
    focusLandmark(1);
    focusLandmark(1);
    expect(at()).toBe("tiles");
    // Focus beside the dividers is still the tiles': the next stop is the dividers.
    focusLandmark(1);
    expect(document.activeElement).toBe(first);
    second.focus();
    focusLandmark(1);
    expect(at()).toBe("cli");
    focusLandmark(-1);
    expect(document.activeElement).toBe(second);
    focusLandmark(-1);
    expect(document.activeElement).toBe(tiles);
  });

  it("skips a stop of only some elements while none of them shows", () => {
    region("nav");
    const tiles = region("tiles");
    const host = tiles.appendChild(document.createElement("div"));
    unregisters.push(registerLandmark("dividers", host, { only: "[data-tile-divider]" }));
    region("cli");
    buttonOf(tiles).focus();
    focusLandmark(1);
    expect(at()).toBe("cli");
  });

  it("enters a stop with an entry at its entry, on a cold start and after focus was elsewhere in it", () => {
    region("nav");
    const strip = document.body.appendChild(document.createElement("div"));
    strip.dataset.stop = "strip";
    const entry = strip.appendChild(document.createElement("button"));
    entry.dataset.entry = "";
    const chip = strip.appendChild(document.createElement("button"));
    unregisters.push(registerLandmark("strip", strip, { entry: "[data-entry]" }));
    region("tiles");
    focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER);
    focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER);
    expect(document.activeElement).toBe(entry);
    chip.focus();
    focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER);
    expect(at()).toBe("tiles");
    focusLandmark(-1, BOTTOM_SLOT_LANDMARK_ORDER);
    expect(document.activeElement).toBe(entry);
  });

  it("enters a stop whose entry isn't drawn as it would without one", () => {
    region("nav");
    const strip = document.body.appendChild(document.createElement("div"));
    strip.dataset.stop = "strip";
    strip.appendChild(document.createElement("button")).textContent = "chip";
    unregisters.push(registerLandmark("strip", strip, { entry: "[data-entry]" }));
    region("tiles");
    buttonOf(strip).focus();
    focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER);
    focusLandmark(-1, BOTTOM_SLOT_LANDMARK_ORDER);
    expect(document.activeElement).toBe(buttonOf(strip));
  });

  it("names the stop holding focus, a part's included, or null outside every stop", () => {
    const nav = region("nav");
    region("tiles");
    const part = document.body.appendChild(document.createElement("div"));
    const inPart = part.appendChild(document.createElement("button"));
    const outside = document.body.appendChild(document.createElement("button"));
    unregisters.push(registerLandmarkPart("tiles", part));
    buttonOf(nav).focus();
    expect(focusedLandmarkStop()).toBe("nav");
    inPart.focus();
    expect(focusedLandmarkStop()).toBe("tiles");
    outside.focus();
    expect(focusedLandmarkStop()).toBeNull();
  });

  it("does nothing with no stop registered", () => {
    expect(focusLandmark(1)).toBe(false);
  });

  it("puts the file area's stop right after the nav's when the area is on main's left", () => {
    const left = withFileAreaOnLeft(MAIN_RIGHT_SLOT_LANDMARK_ORDER);
    expect(left.slice(0, 4)).toEqual(["title-bar", "nav", "file-area", "strip"]);
    expect(left.filter((stop) => stop === "file-area")).toHaveLength(1);
    // An order with no nav (none here) is left as it is.
    expect(withFileAreaOnLeft(["tiles", "file-area"])).toEqual(["tiles", "file-area"]);
  });
});
