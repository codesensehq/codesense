// SPDX-License-Identifier: MIT
/**
 * ⌥⌘\ opens the nav's selected file to the side: the file row holding keyboard focus, else the
 * row the nav marks selected. With no file selected, or a file that opens no tile, it does
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = "/orgs/acme/default/content";
const keys = vi.hoisted(() => ({
  of: vi.fn((_team: string, path: string) =>
    path.endsWith(".md") ? `doc:acme:default/${path.split("/").pop()}` : null,
  ),
}));
vi.mock("./tile-key-actions", () => ({ fileTileKeyOf: keys.of }));
const side = vi.hoisted(() => ({ open: vi.fn((..._: unknown[]) => true) }));
vi.mock("./tile-menu-moves", () => ({ openToTheSide: side.open }));

import { openNavFileToTheSide } from "./nav-open-to-the-side";

const TEAM = "acme:default";

/** A nav file row as the nav draws it: a list item holding its click button. */
function row(path: string, selected = false): HTMLButtonElement {
  const item = document.createElement("div");
  item.setAttribute("role", "listitem");
  item.dataset.filepath = `${ROOT}/${path}`;
  if (selected) item.className = "cs-sidebar-item-selected";
  const button = document.createElement("button");
  item.append(button);
  document.body.append(item);
  return button;
}

beforeEach(() => {
  side.open.mockClear();
  keys.of.mockClear();
});
afterEach(() => document.body.replaceChildren());

describe("⌥⌘\\ on the nav's selected file", () => {
  it("opens the file row holding keyboard focus to the side", () => {
    row("plan.md", true);
    row("notes.md").focus();
    expect(openNavFileToTheSide(TEAM)).toBe(true);
    expect(keys.of).toHaveBeenCalledWith(TEAM, `${ROOT}/notes.md`);
    expect(side.open).toHaveBeenCalledWith(TEAM, "doc:acme:default/notes.md");
  });

  it("opens the row the nav marks selected when focus is elsewhere", () => {
    row("notes.md");
    row("plan.md", true);
    expect(openNavFileToTheSide(TEAM)).toBe(true);
    expect(side.open).toHaveBeenCalledWith(TEAM, "doc:acme:default/plan.md");
  });

  it("does nothing with no file selected", () => {
    row("notes.md");
    expect(openNavFileToTheSide(TEAM)).toBe(false);
    expect(side.open).not.toHaveBeenCalled();
  });

  it("does nothing for a file that opens no tile", () => {
    row("build.rs", true);
    expect(openNavFileToTheSide(TEAM)).toBe(false);
    expect(side.open).not.toHaveBeenCalled();
  });
});
