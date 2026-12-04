// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

/** Each scope's tree, as the host draws it. */
const trees = vi.hoisted(() => ({}) as Record<string, MosaicNode | null>);
vi.mock("@/shared/stores/viewer-store", async (original) => ({
  ...(await original<typeof import("@/shared/stores/viewer-store")>()),
  selectScopeTileRoot: (_s: unknown, scopeId: string) => trees[scopeId] ?? null,
}));

import { feedTileFocus, scopeHoldingCell } from "./tile-focus-feed";
import type { ViewerState } from "@/shared/stores/viewer-store";

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const focus = () => focusOfTeam(useTileFocus.getState().byTeam, TEAM);

/** A button in `parent`, focused. */
function press(parent: HTMLElement): HTMLButtonElement {
  const button = parent.appendChild(document.createElement("button"));
  button.focus();
  return button;
}

/** The host's mount with a body, its frame holding `cell`'s tabs. */
function tile(mount: HTMLElement, cell: string, body = cell): HTMLElement {
  const el = mount.appendChild(document.createElement("div"));
  el.dataset.tileBody = body;
  const frame = el.appendChild(document.createElement("div"));
  frame.dataset.tileFrame = cell;
  return frame;
}

let mount: HTMLElement;
let stop: () => void;
beforeEach(() => {
  useTileFocus.setState({ byTeam: {} });
  mount = document.body.appendChild(document.createElement("div"));
  mount.dataset.tileHostMount = "";
  stop = feedTileFocus(TEAM);
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
});

describe("the tile focus feed", () => {
  it("focuses the tile keyboard focus moves into, by its frame's cell", () => {
    press(tile(mount, BOARD, NOTES));
    expect(focus()).toEqual({ focused: BOARD, last: null, recent: [BOARD] });
    press(tile(mount, NOTES));
    expect(focus()).toEqual({ focused: NOTES, last: BOARD, recent: [NOTES, BOARD] });
  });

  it("focuses a workspace leaf, which has no frame, by its body", () => {
    const body = mount.appendChild(document.createElement("div"));
    body.dataset.tileBody = "w1";
    press(body);
    expect(focus().focused).toBe("w1");
  });

  it("ignores focus inside a warm team hidden behind the one on screen", () => {
    press(tile(mount, BOARD));
    const hidden = document.body.appendChild(document.createElement("div"));
    hidden.style.display = "none";
    const inner = hidden.appendChild(document.createElement("div"));
    inner.dataset.tileHostMount = "";
    tile(inner, NOTES).dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    hidden.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(focus()).toEqual({ focused: BOARD, last: null, recent: [BOARD] });
  });

  it("leaves no tile focused once focus moves out of the tiles, keeping the last one", () => {
    press(tile(mount, BOARD));
    press(document.body);
    expect(focus()).toEqual({ focused: null, last: BOARD, recent: [BOARD] });
  });

  it("stops feeding once stopped", () => {
    stop();
    press(tile(mount, BOARD));
    expect(focus().focused).toBeNull();
  });
});

describe("the tile focus feed with two hosts", () => {
  const OTHER = "acme:other";
  const W1 = "w1";
  const leaf = (id: string): MosaicNode => ({ kind: "leaf", id }) as MosaicNode;
  const focusOf = (scope: string) => focusOfTeam(useTileFocus.getState().byTeam, scope);
  let other: HTMLElement;
  let stopOther: () => void;
  beforeEach(() => {
    trees[TEAM] = leaf(BOARD);
    trees[OTHER] = leaf(W1);
    other = document.body.appendChild(document.createElement("div"));
    other.dataset.tileHostMount = "";
    stopOther = feedTileFocus(OTHER);
  });
  afterEach(() => {
    stopOther();
    for (const key of Object.keys(trees)) delete trees[key];
  });

  it("focuses the tile in the scope whose tree holds it, and leaves the other with none", () => {
    press(tile(mount, BOARD));
    expect(focus().focused).toBe(BOARD);
    expect(focusOf(OTHER).focused).toBeNull();
    const body = other.appendChild(document.createElement("div"));
    body.dataset.tileBody = W1;
    press(body);
    expect(focusOf(OTHER).focused).toBe(W1);
    expect(focus()).toEqual({ focused: null, last: BOARD, recent: [BOARD] });
  });

  it("a cell no fed scope holds focuses nothing", () => {
    press(tile(mount, BOARD));
    press(tile(other, "doc:acme:other/gone.md"));
    expect(focus().focused).toBeNull();
    expect(focusOf(OTHER).focused).toBeNull();
  });

  it("a cell in a shared body layer, outside both hosts, focuses the scope that holds it", () => {
    const layer = document.body.appendChild(document.createElement("div"));
    layer.dataset.tileBodyLayer = "";
    const body = layer.appendChild(document.createElement("div"));
    body.dataset.tileBody = W1;
    press(body);
    expect(focusOf(OTHER).focused).toBe(W1);
    expect(focus().focused).toBeNull();
  });

  it("focus outside every tile leaves both with none", () => {
    press(tile(mount, BOARD));
    press(document.body);
    expect(focus().focused).toBeNull();
    expect(focusOf(OTHER).focused).toBeNull();
  });

  it("one host stopping keeps the other fed", () => {
    stopOther();
    press(tile(mount, BOARD));
    expect(focus().focused).toBe(BOARD);
    stopOther = feedTileFocus(OTHER);
  });

  it("listens once for the window, and a scope fed twice keeps feeding until both stop", () => {
    stop();
    stopOther();
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const stops = [feedTileFocus(TEAM), feedTileFocus(TEAM), feedTileFocus(OTHER)];
    expect(add.mock.calls.filter(([type]) => type === "focusin")).toHaveLength(1);
    stops[0]!();
    stops[0]!();
    press(tile(mount, BOARD));
    expect(focus().focused).toBe(BOARD);
    stops[1]!();
    stops[2]!();
    expect(remove.mock.calls.filter(([type]) => type === "focusin")).toHaveLength(1);
    press(document.body);
    expect(focus().focused).toBe(BOARD);
    // The outer hooks stop again; a stop is called once.
    stop = feedTileFocus(TEAM);
    stopOther = feedTileFocus(OTHER);
  });
});

describe("scopeHoldingCell", () => {
  const state = {} as ViewerState;
  const leaf = (id: string): MosaicNode => ({ kind: "leaf", id }) as MosaicNode;
  beforeEach(() => {
    trees.a = leaf("x");
    trees.b = {
      kind: "split",
      axis: "row",
      children: [leaf("y"), leaf("z")],
      sizes: [50, 50],
    } as MosaicNode;
  });
  afterEach(() => {
    for (const key of Object.keys(trees)) delete trees[key];
  });

  it("names the scope whose tree holds the cell", () => {
    expect(scopeHoldingCell(state, ["a", "b"], "x")).toBe("a");
    expect(scopeHoldingCell(state, ["a", "b"], "z")).toBe("b");
  });

  it("is null when no scope holds it, or a scope has no tree", () => {
    expect(scopeHoldingCell(state, ["a", "b"], "w")).toBeNull();
    expect(scopeHoldingCell(state, ["none"], "x")).toBeNull();
    expect(scopeHoldingCell(state, [], "x")).toBeNull();
  });
});
