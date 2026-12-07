// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { layoutSheet } from "../lib/sheet-layout";
import type { SheetCell, SheetData } from "../lib/sheet-types";
import { SheetGrid } from "./sheet-grid";

afterEach(cleanup);

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", StubResizeObserver);
// jsdom has no layout: the grid is 800 × 400.
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
Object.defineProperty(HTMLElement.prototype, "clientHeight", {
  configurable: true,
  get: () => 400,
});
// jsdom has no scrolling: a scroll the grid asks for is noted and not done.
Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;

function sheetOf(over: Partial<SheetData> = {}): SheetData {
  const cells: SheetCell[] = [
    { r: 0, c: 0, text: "Item" },
    { r: 1, c: 1, text: "30", num: true, formula: "B2+C2" },
    { r: 2, c: 0, text: "Site", link: "https://example.com/x" },
  ];
  return {
    name: "Budget",
    rows: 5000,
    cols: 200,
    shownRows: 5000,
    shownCols: 200,
    cells,
    merges: [],
    colWidths: Array.from({ length: 200 }, () => 64),
    frozenRows: 1,
    frozenCols: 0,
    ...over,
  };
}

const mount = (sheet: SheetData, extra: Partial<Parameters<typeof SheetGrid>[0]> = {}) => {
  const onSelect = vi.fn();
  const onOpenLink = vi.fn();
  const utils = render(
    <SheetGrid
      layout={layoutSheet(sheet)}
      selection={{ r: 1, c: 1 }}
      onSelect={onSelect}
      onOpenLink={onOpenLink}
      {...extra}
    />,
  );
  return { ...utils, onSelect, onOpenLink };
};

describe("the sheet grid", () => {
  it("draws only the cells in view of a 5,000 × 200 sheet", () => {
    mount(sheetOf());
    const drawn = screen.getAllByRole("gridcell").length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(1_000);
    expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "5000");
  });

  it("outlines the selected cell and selects a cell on click", () => {
    const { onSelect, container } = mount(sheetOf());
    const selected = container.querySelector("[data-selected]") as HTMLElement;
    expect(selected.dataset.address).toBe("B2");
    expect(selected.style.boxShadow).toContain("var(--primary)");
    fireEvent.click(container.querySelector('[data-address="C3"]')!);
    expect(onSelect).toHaveBeenCalledWith({ r: 2, c: 2 });
  });

  it("keeps the frozen row in its own layer that sticks to the top", () => {
    const { container } = mount(sheetOf());
    const header = container.querySelector('[data-address="A1"]')!;
    expect((header.parentElement as HTMLElement).style.position).toBe("sticky");
    expect((header.parentElement as HTMLElement).style.top).toBe("0px");
    const body = container.querySelector('[data-address="A3"]')!;
    expect((body.parentElement as HTMLElement).style.position).not.toBe("sticky");
    expect(screen.getByRole("grid")).toHaveAttribute("data-frozen-rows", "1");
  });

  it("opens a link on a modified click and on Enter, and a plain click only selects", () => {
    const { container, onOpenLink } = mount(sheetOf(), { selection: { r: 2, c: 0 } });
    const link = container.querySelector('[data-address="A3"]')!;
    fireEvent.click(link);
    expect(onOpenLink).not.toHaveBeenCalled();
    fireEvent.click(link, { metaKey: true });
    expect(onOpenLink).toHaveBeenCalledWith("https://example.com/x");
    fireEvent.keyDown(screen.getByRole("grid"), { key: "Enter" });
    expect(onOpenLink).toHaveBeenCalledTimes(2);
  });

  it("moves the selection with the arrow keys, within the sheet", () => {
    const { onSelect } = mount(sheetOf({ shownRows: 3, shownCols: 3 }));
    fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowDown" });
    expect(onSelect).toHaveBeenLastCalledWith({ r: 2, c: 1 });
    fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith({ r: 1, c: 2 });
    fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowUp" });
    expect(onSelect).toHaveBeenLastCalledWith({ r: 0, c: 1 });
  });
});
