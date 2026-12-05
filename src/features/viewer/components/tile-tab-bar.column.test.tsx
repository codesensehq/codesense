// SPDX-License-Identifier: MIT
/**
 * A column tab bar: the tile tab bar drawn in a cell of the window's top row over its column (the
 * file area's "Open files"). Its tabs are the bar's own, restyled; they fold into "+N ⌄" from what
 * fits in the cell, last first, and the active one never folds. A frame whose view has a column
 * bar portals the cell's one bar into it and draws none above the body.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TileHost, type TileBodyContext } from "@/shared/tiling/tile-host";
import { bodyCounts, FakeBody, leaf } from "@/shared/tiling/tile-host.test-util";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { openTab } from "@/shared/tiling/tile-tabs";

import { foldedKeys } from "../lib/use-column-fold";
import { TileTabBar, type TileTab } from "./tile-tab-bar";
import { TileTabFrame, TileTabsContext, type TileTabsView } from "./tile-tab-frame";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

const file = (name: string): TileTab => ({ key: `doc:acme:core/${name}`, kind: "file", name });
const TABS = ["ux.md", "direction.md", "repro.md", "notes.md"].map(file);

/** Each pill draws 100 px wide, "+N" 40 px, and the lane before the controls `room` px. */
function layOut(room: number) {
  const rect = (width: number) => ({
    width,
    height: 24,
    top: 0,
    left: 0,
    right: width,
    bottom: 24,
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute("data-tile-tab")) return rect(100) as DOMRect;
    if (this.hasAttribute("data-tile-tab-more")) return rect(40) as DOMRect;
    return rect(0) as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.querySelector(":scope > [role='tablist']") ? room : 0;
  });
}

afterEach(() => vi.restoreAllMocks());

function columnBar(props: Partial<Parameters<typeof TileTabBar>[0]> = {}) {
  return render(
    <TooltipProvider>
      <TileTabBar
        tabs={TABS}
        activeKey={TABS[0].key}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        menuOf={() => <DropdownMenuItem>Copy path</DropdownMenuItem>}
        column={{ label: "Open files" }}
        {...props}
      />
    </TooltipProvider>,
  );
}

const pills = () =>
  within(screen.getByRole("tablist", { name: "Open files" }))
    .getAllByRole("tab")
    .map((t) => t.getAttribute("aria-label"));

describe("a column tab bar", () => {
  it("is a labelled tab list of the bar's own tabs, then ⋯ at its end; the active pill carries ✕", () => {
    layOut(1000);
    columnBar();
    expect(pills()).toEqual(["ux.md", "direction.md", "repro.md", "notes.md"]);
    const bar = screen.getByTestId("tile-tab-bar");
    expect(bar.hasAttribute("data-column-bar")).toBe(true);
    // No tile ✕ after ⋯: the active pill's own ✕ shows at rest, the others' on hover.
    expect(screen.queryByRole("button", { name: "Close ux.md" })).toBeNull();
    const closeOf = (key: string) =>
      bar.querySelector(`[data-tile-tab="${key}"] [data-tile-tab-close]`)!;
    expect(closeOf(TABS[0].key).className).toContain("opacity-100");
    expect(closeOf(TABS[1].key).className).toContain("opacity-0");
    const more = screen.getByRole("button", { name: "More for ux.md" });
    expect(bar.lastElementChild?.contains(more)).toBe(true);
  });

  it("selects, closes by its ✕ and opens a tab's menu as a tile's bar does", () => {
    layOut(1000);
    const onSelect = vi.fn();
    const onClose = vi.fn();
    columnBar({ onSelect, onClose });
    fireEvent.click(screen.getByRole("tab", { name: "repro.md" }));
    expect(onSelect).toHaveBeenCalledWith(TABS[2].key);
    const bar = screen.getByTestId("tile-tab-bar");
    fireEvent.click(bar.querySelector(`[data-tile-tab="${TABS[0].key}"] [data-tile-tab-close]`)!);
    expect(onClose).toHaveBeenCalledWith(TABS[0].key);
    fireEvent.contextMenu(screen.getByRole("tab", { name: "notes.md" }));
    expect(screen.getByRole("menuitem", { name: "Copy path" })).toBeTruthy();
  });

  it("folds the last pills first into '+N ⌄', outlined, before any would clip", () => {
    // Active (100) + "+N" (40) + a gap: 144; one more pill takes 104: 248.
    layOut(250);
    columnBar();
    expect(pills()).toEqual(["ux.md", "direction.md"]);
    const fold = screen.getByRole("button", { name: "2 more tabs" });
    expect(fold.textContent).toBe("+2");
    expect(fold.querySelector("svg")).not.toBeNull();
    expect(fold.className).toContain("ring-1");
  });

  it("never folds the active pill; +N lists the folded ones in tab order and shows the one picked", async () => {
    layOut(150);
    const onSelect = vi.fn();
    columnBar({ activeKey: TABS[2].key, onSelect });
    expect(pills()).toEqual(["repro.md"]);
    const fold = screen.getByRole("button", { name: "3 more tabs" });
    fireEvent.pointerDown(fold, { button: 0, ctrlKey: false });
    const rows = await screen.findAllByRole("menuitem");
    expect(rows.map((r) => r.textContent)).toEqual(["ux.md", "direction.md", "notes.md"]);
    fireEvent.click(rows[2]);
    expect(onSelect).toHaveBeenCalledWith(TABS[3].key);
  });

  it("the active pill truncates down to 72 px; the others never shrink", () => {
    layOut(1000);
    columnBar({ activeKey: TABS[1].key });
    const wrap = (key: string) =>
      screen.getByTestId("tile-tab-bar").querySelector(`[data-tile-tab="${key}"]`)!.className;
    expect(wrap(TABS[1].key)).toContain("min-w-[72px]");
    expect(wrap(TABS[0].key)).toContain("shrink-0");
  });

  it("draws its tabs as tabs: the active one joins the file below, the rest sit flat", () => {
    layOut(1000);
    columnBar();
    const active = screen.getByRole("tab", { name: "ux.md" });
    expect(active.className).toContain("cs-tab-item-active");
    expect(active.className).toContain("-mb-px");
    expect(active.className).not.toContain("rounded-[6px]");
    expect(screen.getAllByRole("tab").filter((t) => t !== active)[0].className).toContain(
      "cs-tab-item",
    );
  });
});

describe("foldedKeys", () => {
  const keys = ["a", "b", "c", "d"];
  const widths = new Map(keys.map((k) => [k, 100]));
  const fold = (room: number, activeKey = "a") =>
    foldedKeys({ keys, activeKey, widths, room, gap: 4, foldWidth: 40 });

  it("folds nothing while every pill fits", () => {
    expect(fold(412)).toEqual([]);
  });

  it("folds last first, in tab order, and never the active key", () => {
    expect(fold(250)).toEqual(["c", "d"]);
    expect(fold(250, "d")).toEqual(["b", "c"]);
    expect(fold(10, "c")).toEqual(["a", "b", "d"]);
  });

  it("shows a key not measured yet, so it can be", () => {
    expect(
      foldedKeys({ keys, activeKey: "a", widths: new Map(), room: 0, gap: 4, foldWidth: 40 }),
    ).toEqual([]);
  });
});

describe("a frame with a column bar", () => {
  const counts = bodyCounts();
  const renderBody = (key: string, context: TileBodyContext) => (
    <FakeBody tileKey={key} context={context} counts={counts} />
  );

  it("portals the cell's one bar into the column's cell and draws none above the body", () => {
    layOut(1000);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const [one, two] = TABS;
    const cells = openTab(new Map(), one.key, two.key);
    const view: TileTabsView = {
      cells,
      describe: (key) => ({ key, kind: tileKindOf(key) ?? "file", name: key }),
      onSelect: vi.fn(),
      onClose: vi.fn(),
      columnBar: { host, label: "Open files" },
    };
    render(
      <TooltipProvider>
        <TileTabsContext.Provider value={view}>
          <TileHost
            node={leaf(one.key)}
            renderBody={renderBody}
            wrapBody={TileTabFrame}
            cellTabs={cells}
            onSizesCommit={vi.fn()}
          />
        </TileTabsContext.Provider>
      </TooltipProvider>,
    );
    const bars = document.querySelectorAll("[data-tile-bar]");
    expect(bars).toHaveLength(1);
    expect(host.contains(bars[0])).toBe(true);
    const list = within(host).getByRole("tablist", { name: "Open files" });
    expect(within(list).getAllByRole("tab")).toHaveLength(2);
    // The shown body's panel is labelled by its tab in the column's bar.
    const panel = screen.getByTestId(`body-${two.key}`).closest("[role='tabpanel']")!;
    const tab = document.getElementById(panel.getAttribute("aria-labelledby")!);
    expect(tab?.getAttribute("aria-selected")).toBe("true");
    expect(host.contains(tab)).toBe(true);
    act(() => host.remove());
  });
});
