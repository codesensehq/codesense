// SPDX-License-Identifier: MIT
/**
 * A diff tab's parts in a narrow tile: from 320 px up its bar shows the worktree picker then
 * ‹ ›; at XS ‹ › fold into its ⋯, first, and the picker keeps its place.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { tileSizeClass } from "@/shared/tiling/size-class";
import { TileSizeClassContext } from "@/shared/tiling/use-tile-size-class";

const nav = vi.hoisted(() => ({ prev: vi.fn(), next: vi.fn() }));
vi.mock("@/features/viewer/components/diff-tile-body", () => ({
  diffNavigatorOf: () => nav,
}));

vi.mock("@/features/viewer/lib/tile-doc-file", () => ({
  useTileDocFile: (key: string) => ({
    filePath: `/orgs/acme/core/content/${key.split("/").pop()}`,
  }),
}));
vi.mock("@/features/viewer/components/file-tab-menu", () => ({
  FileTabMenu: ({ tileKey }: { tileKey: string }) => <div data-file-menu-of={tileKey} />,
}));

import { controlsOfTab, menuOfTab, tabMenuOf } from "./cell-tab-parts";

const KEY = "diff:source:wt-demo-63";

function controls(width: number) {
  return render(
    <TileSizeClassContext.Provider value={tileSizeClass({ width, height: 800 })}>
      <div data-testid="controls">{controlsOfTab(KEY, vi.fn())}</div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">More</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>{menuOfTab(KEY, "acme:core")}</DropdownMenuContent>
      </DropdownMenu>
    </TileSizeClassContext.Provider>,
  );
}
const openMenu = () =>
  fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), {
    button: 0,
    ctrlKey: false,
  });

describe("a diff tab's ‹ › in a narrow tile", () => {
  it("at 320 px sit after the picker in the bar, and not in ⋯", async () => {
    controls(320);
    const bar = screen.getByTestId("controls");
    const picker = bar.querySelector("[data-tile-diff-picker]")!;
    const prev = screen.getByRole("button", { name: "Previous change" });
    expect(picker.compareDocumentPosition(prev) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next change" })).toBeTruthy();
    openMenu();
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitem", { name: "Previous change" })).toBeNull();
  });

  it("at 319 px fold into ⋯, first, and the picker keeps its place", async () => {
    controls(319);
    const bar = screen.getByTestId("controls");
    expect(bar.querySelector("[data-tile-diff-picker]")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Previous change" })).toBeNull();
    openMenu();
    const items = await screen.findAllByRole("menuitem");
    expect(items.slice(0, 2).map((item) => item.textContent)).toEqual([
      "Previous change",
      "Next change",
    ]);
    fireEvent.click(items[1]);
    expect(nav.next).toHaveBeenCalled();
  });
});

describe("a file tab's controls", () => {
  it("are the mode switch then the save state, with no Edit or Done: nothing is said of an untouched file", () => {
    for (const key of ["doc:acme:core/notes.md", "doc:acme:core/board.html"]) {
      const view = render(<div>{controlsOfTab(key, vi.fn())}</div>);
      expect(screen.queryByRole("button", { name: /^(Edit|Done)$/ })).toBeNull();
      expect(screen.queryByTestId("file-save-state")).toBeNull();
      expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual([
        "Rendered",
        "Source",
      ]);
      view.unmount();
    }
  });

  it("are the save state alone for a code file, in a team's content or outside it", () => {
    for (const key of ["doc:acme:core/app.ts", "docpath:acme:core/repo/app.ts"]) {
      const view = render(<div>{controlsOfTab(key, vi.fn())}</div>);
      expect(screen.queryByRole("radio")).toBeNull();
      view.unmount();
    }
  });
});

describe("a file tab's own items", () => {
  it("are the file's ⋯ items, for a markdown or an HTML file", () => {
    const { container } = render(
      <>
        {menuOfTab("doc:acme:core/notes.md", "acme:core")}
        {menuOfTab("doc:acme:core/board.html", "acme:core")}
      </>,
    );
    const menus = [...container.querySelectorAll("[data-file-menu-of]")];
    expect(menus.map((menu) => menu.getAttribute("data-file-menu-of"))).toEqual([
      "doc:acme:core/notes.md",
      "doc:acme:core/board.html",
    ]);
  });
});

describe("a tab's Move to file area", () => {
  function menuOf(key: string) {
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">More</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>{tabMenuOf("acme:core", "cell-1", key)}</DropdownMenuContent>
      </DropdownMenu>,
    );
    openMenu();
  }

  it("is a live row on a file's tab menu", async () => {
    menuOf("doc:acme:core/notes.md");
    const row = await screen.findByRole("menuitem", { name: "Move to file area" });
    expect(row.getAttribute("aria-disabled")).toBeNull();
  });

  it("is disabled with its reason on a page only the area holds", async () => {
    menuOf("page:settings");
    const row = await screen.findByRole("menuitem", { name: /^Move to file area/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.textContent).toContain("Settings apply to the whole app");
  });
});
