// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { SlashMenu } from "./slash-menu";
import { SLASH_ITEMS, type SlashMenuState } from "../lib/slash-commands";

const RECT = { left: 10, bottom: 20 } as DOMRect;

function makeState(over: Partial<SlashMenuState> = {}): SlashMenuState {
  return { items: SLASH_ITEMS.slice(0, 3), clientRect: () => RECT, select: vi.fn(), ...over };
}

describe("SlashMenu", () => {
  it("keeps the editor's focus when the list itself is pressed, off any row", () => {
    render(<SlashMenu state={makeState()} registerKeyHandler={() => {}} />);
    expect(fireEvent.mouseDown(screen.getByRole("listbox", { name: "Insert a block" }))).toBe(
      false,
    );
  });

  it("draws over the page from the body, not inside the tile that opened it", () => {
    render(
      <div data-tile-body="t" className="isolate">
        <SlashMenu state={makeState()} registerKeyHandler={() => {}} />
      </div>,
    );
    const list = screen.getByRole("listbox", { name: "Insert a block" });
    expect(list.parentElement).toBe(document.body);
    expect(list.closest("[data-tile-body]")).toBeNull();
  });

  it("ArrowDown + Enter selects the highlighted block via the editor's forwarded keys", () => {
    const state = makeState();
    let keydown: ((e: KeyboardEvent) => boolean) | null = null;
    render(<SlashMenu state={state} registerKeyHandler={(fn) => (keydown = fn)} />);
    act(() => {
      expect(keydown!(new KeyboardEvent("keydown", { key: "ArrowDown" }))).toBe(true);
    });
    act(() => {
      expect(keydown!(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(true);
    });
    expect(state.select).toHaveBeenCalledWith(SLASH_ITEMS[1]);
    // Escape falls through to the suggestion plugin, which closes the menu.
    expect(keydown!(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(false);
  });

  it("keeps the editor's selection when a row is pressed", () => {
    const state = makeState();
    render(<SlashMenu state={state} registerKeyHandler={() => {}} />);
    const row = screen.getAllByRole("option")[0];
    expect(fireEvent.mouseDown(row)).toBe(false);
    fireEvent.click(row);
    expect(state.select).toHaveBeenCalledWith(SLASH_ITEMS[0]);
  });
});
