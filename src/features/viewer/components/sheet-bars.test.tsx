// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  publishSheetView,
  resetSheetViewsForTests,
  sheetViewOf,
  type SheetView,
} from "../lib/sheet-view-state";
import { SheetAppBar } from "./sheet-app-bar";
import { SheetStatusLine, sheetSizeText } from "./sheet-status-line";

afterEach(() => {
  cleanup();
  resetSheetViewsForTests();
});

const tab = (name: string, rows = 8, cols = 4) => ({
  name,
  rows,
  cols,
  shownRows: Math.min(rows, 5000),
  shownCols: Math.min(cols, 200),
});
const view = (over: Partial<SheetView> = {}): SheetView => ({
  sheets: [tab("Budget"), tab("Sheet2"), tab("Notes")],
  active: 0,
  selection: null,
  note: null,
  ...over,
});

describe("the app bar", () => {
  it("draws nothing for a tile with no sheet", () => {
    const { container } = render(<SheetAppBar tileKey="t" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the cell's address and its formula as text", () => {
    publishSheetView("t", view({ selection: { address: "D2", formula: "B2+C2", text: "30" } }));
    render(<SheetAppBar tileKey="t" />);
    expect(screen.getByTestId("sheet-cell-ref")).toHaveTextContent("D2");
    expect(screen.getByTestId("sheet-formula")).toHaveTextContent("=B2+C2");
    expect(screen.getByTestId("sheet-name")).toHaveTextContent("Budget");
  });

  it("shows the cell's own text when it has no formula", () => {
    publishSheetView("t", view({ selection: { address: "A1", formula: null, text: "Item" } }));
    render(<SheetAppBar tileKey="t" />);
    expect(screen.getByTestId("sheet-formula")).toHaveTextContent("Item");
  });
});

describe("the status line", () => {
  it("lists the sheets as tabs, the open one selected, and switches on a click", () => {
    publishSheetView("t", view());
    render(<SheetStatusLine tileKey="t" />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Budget", "Sheet2", "Notes"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(tabs[1]!);
    expect(sheetViewOf("t")?.active).toBe(1);
  });

  it("offers the same sheets as a select for a narrow tile", () => {
    publishSheetView("t", view());
    render(<SheetStatusLine tileKey="t" />);
    const select = screen.getByLabelText("Sheet");
    act(() => {
      fireEvent.change(select, { target: { value: "2" } });
    });
    expect(sheetViewOf("t")?.active).toBe(2);
  });

  it("says how big the sheet is, and how much of it shows when the gate cut it", () => {
    expect(sheetSizeText(tab("A", 8, 4))).toBe("8 rows × 4 columns");
    expect(sheetSizeText(tab("A", 1, 1))).toBe("1 row × 1 column");
    expect(sheetSizeText(tab("A", 12_000, 4))).toBe("Showing 5,000 of 12,000 rows");
    expect(sheetSizeText(tab("A", 12_000, 300))).toBe(
      "Showing 5,000 of 12,000 rows · 200 of 300 columns",
    );
  });

  it("shows a note in place of the size", () => {
    publishSheetView("t", view({ note: "There is no sheet “Nope” in this file. Showing Budget." }));
    render(<SheetStatusLine tileKey="t" />);
    expect(screen.getByTestId("sheet-status")).toHaveTextContent("There is no sheet “Nope”");
  });
});
