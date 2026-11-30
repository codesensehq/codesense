// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";

import { feedTileFocus } from "./tile-focus-feed";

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
