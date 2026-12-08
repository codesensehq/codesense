// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { tabBarFit } from "@/shared/tiling/size-class";
import { TileHost, type TileBodyContext } from "@/shared/tiling/tile-host";
import { bodyCounts, FakeBody, leaf, row } from "@/shared/tiling/tile-host.test-util";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { TabBarFitContext } from "@/shared/tiling/use-tile-size-class";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { openTab, type CellTabsMap } from "@/shared/tiling/tile-tabs";

import { declared } from "@/test/declared-css";
import { setTileDragView } from "@/features/viewer/lib/tile-drag-state";
import {
  requestTileTabMenu,
  useTileTabMenuRequest,
} from "@/features/viewer/lib/tile-tab-menu-request";

import { TileTabBar, type TileTab } from "./tile-tab-bar";
import { TileTabFrame, TileTabsContext, type TileTabsView } from "./tile-tab-frame";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

const DOC: TileTab = {
  key: "doc:acme:core/team-handbook.md",
  kind: "file",
  name: "team-handbook.md",
};

function bar(props: Partial<Parameters<typeof TileTabBar>[0]> = {}) {
  return render(
    <TooltipProvider>
      <TileTabBar
        tabs={[DOC]}
        activeKey={DOC.key}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        {...props}
      />
    </TooltipProvider>,
  );
}

describe("TileTabBar", () => {
  it("shows the bar for one tab: its tab, + New tab, the controls, ⋯ and ✕", () => {
    bar({
      onNewTab: vi.fn(),
      controls: <button type="button">Edit</button>,
      menuOf: () => <DropdownMenuItem>Copy path</DropdownMenuItem>,
    });
    const tabs = within(screen.getByRole("tablist", { name: "Tabs in this tile" }));
    expect(tabs.getAllByRole("tab")).toHaveLength(1);
    expect(tabs.getByRole("tab", { name: "team-handbook.md" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "New tab" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More for team-handbook.md" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close team-handbook.md" })).toBeTruthy();
  });

  it("draws no + New tab and no ⋯ without them", () => {
    bar();
    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
  });

  it("truncates a long name before its team chip, keeping the full text as tooltip and name", () => {
    const name = "a very long agent name that cannot fit in a narrow tile at all";
    const agent: TileTab = {
      key: "agent:acme:team-2/review.bot_1",
      kind: "agent",
      name,
      fullName: `${name}, Team 2`,
      chip: <span>Team 2</span>,
    };
    const { container } = bar({ tabs: [agent], activeKey: agent.key });
    const tab = screen.getByRole("tab", { name: `${name}, Team 2` });
    expect(tab.getAttribute("title")).toBe(`${name}, Team 2`);
    const label = tab.querySelector("[data-tile-tab-name]")!;
    const chip = tab.querySelector("[data-tile-tab-chip]")!;
    // The name shrinks and the chip, after it, never does. That the chip stays whole in a narrow
    // tile takes a layout engine: `tests/e2e-mock/tiles/tab-chip.spec.ts`.
    expect(label.className).toContain("min-w-0");
    expect(chip.className).toContain("flex-shrink-0");
    expect(label.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(chip as HTMLElement).getByText("Team 2")).toBeTruthy();
    expect(container.querySelector("[data-tile-tab-name]")?.textContent).not.toBe("");
  });

  it("selects on click, closes on ✕, middle-click and Delete, and moves focus with arrows", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const shell: TileTab = { key: "tab_7F3e", kind: "shell", name: "zsh" };
    bar({ tabs: [DOC, shell], onSelect, onClose });
    fireEvent.click(screen.getByRole("tab", { name: "zsh" }));
    expect(onSelect).toHaveBeenCalledWith("tab_7F3e");
    fireEvent.click(screen.getByRole("button", { name: "Close team-handbook.md" }));
    expect(onClose).toHaveBeenLastCalledWith(DOC.key);
    fireEvent.pointerDown(screen.getByRole("tab", { name: "zsh" }), { button: 1 });
    expect(onClose).toHaveBeenLastCalledWith("tab_7F3e");
    const first = screen.getByRole("tab", { name: "team-handbook.md" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "zsh" }));
    fireEvent.keyDown(document.activeElement!, { key: "Delete" });
    expect(onClose).toHaveBeenLastCalledWith("tab_7F3e");
  });

  it("opens a right-clicked tab's own menu and leaves the active tab as it is", async () => {
    const onSelect = vi.fn();
    const shell: TileTab = { key: "tab_7F3e", kind: "shell", name: "zsh" };
    const menuOf = (key: string) => <DropdownMenuItem>Menu of {key}</DropdownMenuItem>;
    bar({ tabs: [DOC, shell], activeKey: DOC.key, onSelect, menuOf });
    fireEvent.contextMenu(screen.getByRole("tab", { name: "zsh" }));
    expect(await screen.findByRole("menuitem", { name: "Menu of tab_7F3e" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: `Menu of ${DOC.key}` })).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    // The open menu is modal, so the tabs behind it are hidden from the accessibility tree.
    const first = screen.getByRole("tab", { name: "team-handbook.md", hidden: true });
    expect(first.getAttribute("aria-selected")).toBe("true");
  });

  it("opens a focused tab's menu with Shift+F10, and ⋯ opens the active tab's", async () => {
    const shell: TileTab = { key: "tab_7F3e", kind: "shell", name: "zsh" };
    const menuOf = (key: string) => <DropdownMenuItem>Menu of {key}</DropdownMenuItem>;
    bar({ tabs: [DOC, shell], activeKey: DOC.key, menuOf });
    fireEvent.keyDown(screen.getByRole("tab", { name: "zsh" }), { key: "F10", shiftKey: true });
    expect(await screen.findByRole("menuitem", { name: "Menu of tab_7F3e" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await act(async () => {});
    const more = screen.getByRole("button", { name: "More for team-handbook.md" });
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: `Menu of ${DOC.key}` })).toBeTruthy();
  });

  it("opens a tab's menu on a request for one of its tabs, once", async () => {
    const shell: TileTab = { key: "tab_7F3e", kind: "shell", name: "zsh" };
    const menuOf = (key: string) => <DropdownMenuItem>Menu of {key}</DropdownMenuItem>;
    bar({ tabs: [DOC, shell], activeKey: DOC.key, menuOf });
    act(() => requestTileTabMenu("tab_other"));
    expect(screen.queryByRole("menuitem")).toBeNull();
    act(() => requestTileTabMenu(shell.key));
    expect(await screen.findByRole("menuitem", { name: "Menu of tab_7F3e" })).toBeTruthy();
    expect(useTileTabMenuRequest.getState().request).toBeNull();
  });

  it("closes a tab's menu when its tab leaves the bar", async () => {
    const shell: TileTab = { key: "tab_7F3e", kind: "shell", name: "zsh" };
    const menuOf = (key: string) => <DropdownMenuItem>Menu of {key}</DropdownMenuItem>;
    const props = { activeKey: DOC.key, onSelect: vi.fn(), onClose: vi.fn(), menuOf };
    const view = bar({ tabs: [DOC, shell], ...props });
    fireEvent.contextMenu(screen.getByRole("tab", { name: "zsh" }));
    expect(await screen.findByRole("menuitem", { name: "Menu of tab_7F3e" })).toBeTruthy();

    view.rerender(
      <TooltipProvider>
        <TileTabBar tabs={[DOC]} {...props} />
      </TooltipProvider>,
    );
    await act(async () => {});
    expect(screen.queryByRole("menu")).toBeNull();
    // Back in the bar, the tab's menu stays closed until it is asked for again.
    view.rerender(
      <TooltipProvider>
        <TileTabBar tabs={[DOC, shell]} {...props} />
      </TooltipProvider>,
    );
    await act(async () => {});
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("names each tab's panel when given ids", () => {
    const shell: TileTab = { key: "tab_7F3e", kind: "shell", name: "zsh" };
    bar({
      tabs: [DOC, shell],
      idsOf: (key) => ({ tab: `tab-${key}`, panel: `panel-${key}` }),
    });
    const tab = screen.getByRole("tab", { name: "zsh" });
    expect(tab.id).toBe("tab-tab_7F3e");
    expect(tab.getAttribute("aria-controls")).toBe("panel-tab_7F3e");
  });

  it("opens no menu for a tab whose menu is empty", () => {
    bar({ menuOf: () => null });
    fireEvent.contextMenu(screen.getByRole("tab", { name: "team-handbook.md" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
  });

  it("keeps one tab stop, on the active tab", () => {
    const shell: TileTab = { key: "tab_7F3e", kind: "shell", name: "zsh" };
    bar({ tabs: [DOC, shell], activeKey: shell.key });
    expect(screen.getByRole("tab", { name: "zsh" }).tabIndex).toBe(0);
    expect(screen.getByRole("tab", { name: "team-handbook.md" }).tabIndex).toBe(-1);
  });
});

describe("TileTabBar on a file tab", () => {
  it("draws the 6 px dot as the close control while unsaved, named Unsaved, close", () => {
    const onClose = vi.fn();
    bar({ tabs: [{ ...DOC, dirty: true }], onClose });
    const close = screen.getByRole("button", { name: "Unsaved, close" });
    expect(screen.queryByRole("button", { name: "Close team-handbook.md" })).toBeNull();
    const dot = close.querySelector("[data-tile-tab-dot]");
    expect(dot?.className).toContain("h-1.5");
    expect(dot?.className).toContain("w-1.5");
    // The tab's own close shows the dot always, not only on hover, and closes the same way.
    const own = document.querySelector<HTMLElement>("[data-tile-tab-close]")!;
    expect(own.querySelector("[data-tile-tab-dot]")).not.toBeNull();
    expect(own.className).toContain("opacity-100");
    fireEvent.click(close);
    fireEvent.click(own);
    expect(onClose.mock.calls).toEqual([[DOC.key], [DOC.key]]);
  });

  it("draws ✕ again once saved", () => {
    bar({ tabs: [{ ...DOC, dirty: false }] });
    expect(screen.getByRole("button", { name: "Close team-handbook.md" })).toBeTruthy();
    expect(document.querySelector("[data-tile-tab-dot]")).toBeNull();
  });

  it("dims an unloaded tab's icon and says it was unloaded in its name", () => {
    const { rerender } = bar({ tabs: [{ ...DOC, unloaded: true }] });
    expect(
      screen.getByRole("tab", { name: "team-handbook.md · unloaded to save memory" }),
    ).toBeTruthy();
    expect(document.querySelector("[data-tile-tab-unloaded]")?.className).toContain("opacity-50");
    rerender(
      <TooltipProvider>
        <TileTabBar tabs={[DOC]} activeKey={DOC.key} onSelect={vi.fn()} onClose={vi.fn()} />
      </TooltipProvider>,
    );
    expect(screen.getByRole("tab", { name: "team-handbook.md" })).toBeTruthy();
    expect(document.querySelector("[data-tile-tab-unloaded]")).toBeNull();
  });

  it("names a preview tab in italics, and a pinned one upright", () => {
    const { rerender } = bar({ tabs: [{ ...DOC, preview: true }] });
    const name = () => document.querySelector("[data-tile-tab-name]")!;
    expect(name().className).toContain("italic");
    rerender(
      <TooltipProvider>
        <TileTabBar tabs={[DOC]} activeKey={DOC.key} onSelect={vi.fn()} onClose={vi.fn()} />
      </TooltipProvider>,
    );
    expect(name().className).not.toContain("italic");
  });
});

describe("TileTabBar under the tiles' drag", () => {
  const NOTES: TileTab = { key: "doc:acme:core/notes.md", kind: "file", name: "notes.md" };
  const PLAN: TileTab = { key: "doc:acme:core/plan.md", kind: "file", name: "plan.md" };
  const wrap = (key: string) =>
    screen.getByTestId("tile-tab-bar").querySelector<HTMLElement>(`[data-tile-tab="${key}"]`)!;
  const slid = () =>
    [
      ...screen.getByTestId("tile-tab-bar").querySelectorAll<HTMLElement>("[data-tile-tab-slid]"),
    ].map((el) => el.dataset.tileTab);

  it("hands a press on a tab or the bar's empty part to the drag, and none on its controls", () => {
    const onDragPress = vi.fn();
    bar({ tabs: [DOC, NOTES], onDragPress, onNewTab: vi.fn() });
    fireEvent.pointerDown(screen.getByRole("tab", { name: "notes.md" }), { button: 0 });
    expect(onDragPress).toHaveBeenLastCalledWith(expect.anything(), NOTES.key);
    expect(onDragPress).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(screen.getByTestId("tile-tab-bar"), { button: 0 });
    expect(onDragPress).toHaveBeenLastCalledWith(expect.anything(), null);
    fireEvent.pointerDown(screen.getByRole("button", { name: "New tab" }), { button: 0 });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Close team-handbook.md" }), {
      button: 0,
    });
    fireEvent.pointerDown(screen.getByTestId("tile-tab-bar"), { button: 2 });
    expect(onDragPress).toHaveBeenCalledTimes(2);
  });

  it("marks the drop gap before a tab, and after the last", () => {
    const { rerender } = bar({ tabs: [DOC, NOTES], onDragPress: vi.fn(), dropGap: 0 });
    expect(wrap(DOC.key).className).toContain("border-l-2");
    expect(wrap(NOTES.key).className).not.toContain("border-l-2");
    rerender(
      <TooltipProvider>
        <TileTabBar
          tabs={[DOC, NOTES]}
          activeKey={DOC.key}
          onSelect={vi.fn()}
          onClose={vi.fn()}
          dropGap={2}
        />
      </TooltipProvider>,
    );
    expect(wrap(NOTES.key).className).toContain("border-r-2");
    expect(wrap(DOC.key).className).not.toMatch(/border-[lr]-2/);
  });

  it("slides the tabs from the gap on aside to open it, and lifts the dragged tab", () => {
    const props = { tabs: [DOC, NOTES, PLAN], onDragPress: vi.fn(), dragKey: PLAN.key };
    const { rerender } = bar({ ...props, dropGap: 1 });
    expect(slid()).toEqual([NOTES.key]);
    expect(wrap(NOTES.key).style.transform).toBe("translateX(24px)");
    expect(wrap(PLAN.key).dataset.tileTabLifted).toBe("");
    expect(wrap(PLAN.key).style.transform).toBe("");
    const again = (dropGap: number | null) =>
      rerender(
        <TooltipProvider>
          <TileTabBar
            activeKey={DOC.key}
            onSelect={vi.fn()}
            onClose={vi.fn()}
            {...props}
            dropGap={dropGap}
          />
        </TooltipProvider>,
      );
    again(0);
    expect(slid()).toEqual([DOC.key, NOTES.key]);
    // Beside its own place the tab moves nowhere, so nothing slides.
    again(2);
    expect(slid()).toEqual([]);
    again(3);
    expect(slid()).toEqual([]);
    // The drag over, everything is back.
    again(null);
    expect(slid()).toEqual([]);
    expect(wrap(PLAN.key).dataset.tileTabLifted).toBeUndefined();
  });
});

/** Each tab draws 100 px wide, "+N" 40 px, and the lane `room` px. */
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

describe("TileTabBar in a narrow tile", () => {
  afterEach(() => vi.restoreAllMocks());

  const tab = (n: number, name = `docs/plans/tab-${n}.md`): TileTab => ({
    key: `doc:acme:core/tab-${n}.md`,
    kind: "file",
    name,
  });
  const agent: TileTab = {
    key: "agent:acme:team-2/review.bot_1",
    kind: "agent",
    name: "a very long agent name that cannot fit",
    chip: <span>Team 2</span>,
  };
  // The lane keeps what the bar's controls leave of the tile's width: 70 px here.
  function narrow(width: number, props: Partial<Parameters<typeof TileTabBar>[0]> = {}) {
    layOut(width - 70);
    const tabs = props.tabs ?? [tab(1), tab(2), tab(3), tab(4)];
    return render(
      <TooltipProvider>
        <TabBarFitContext.Provider value={tabBarFit(width)}>
          <TileTabBar
            tabs={tabs}
            activeKey={tabs[0].key}
            onSelect={vi.fn()}
            onClose={vi.fn()}
            {...props}
          />
        </TabBarFitContext.Provider>
      </TooltipProvider>,
    );
  }
  const shownTabs = () =>
    within(screen.getByRole("tablist", { name: "Tabs in this tile" })).getAllByRole("tab");

  it.each([250, 280, 300, 420])(
    "at %i px a long name shrinks beside its whole chip, and no tab sits under a control",
    (width) => {
      narrow(width, { tabs: [agent, tab(1)], activeKey: agent.key });
      const pill = screen.getByRole("tab", { name: agent.name });
      expect(pill.querySelector("[data-tile-tab-name]")!.className).toContain("min-w-0");
      expect(pill.querySelector("[data-tile-tab-chip]")!.className).toContain("flex-shrink-0");
      // The tabs clip inside their own strip, never under the controls after it.
      const list = screen.getByRole("tablist", { name: "Tabs in this tile" });
      expect(list.className).toContain("overflow-hidden");
      expect(within(list).queryByRole("button", { name: /^Close/ })).toBeNull();
    },
  );

  it("drops the folders from names under 420 px, and keeps them at 420", () => {
    const { unmount } = narrow(419);
    expect(shownTabs()[0].querySelector("[data-tile-tab-name]")!.textContent).toBe("tab-1.md");
    expect(shownTabs()[0].getAttribute("aria-label")).toBe("docs/plans/tab-1.md");
    unmount();
    narrow(420);
    expect(shownTabs()[0].querySelector("[data-tile-tab-name]")!.textContent).toBe(
      "docs/plans/tab-1.md",
    );
  });

  it("under 420 px folds minimize into ⋯ and keeps ⋯ and ✕; at 420 it stays a button", async () => {
    const onMinimize = vi.fn();
    const { unmount } = narrow(419, { onMinimize, tileMenu: <div role="menuitem">Own</div> });
    expect(screen.queryByRole("button", { name: "Minimize tile group" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Close/ })).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: /^More for/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Minimize group" }));
    expect(onMinimize).toHaveBeenCalledTimes(1);
    unmount();
    narrow(420, { onMinimize, tileMenu: <div role="menuitem">Own</div> });
    expect(screen.getByRole("button", { name: "Minimize tile group" })).toBeTruthy();
  });

  it("ends the bar with –, □ and ×: × closes the group, not the active tab", () => {
    const onMinimize = vi.fn();
    const onMaximize = vi.fn();
    const onCloseGroup = vi.fn();
    const onClose = vi.fn();
    narrow(420, { onMinimize, onMaximize, onCloseGroup, onClose });
    const buttons = ["Minimize tile group", "Maximize tile group", "Close tile group"].map((name) =>
      screen.getByRole("button", { name }),
    );
    const order = buttons.map((b) => b.compareDocumentPosition(buttons[0]!));
    expect(order.slice(1).every((o) => o & Node.DOCUMENT_POSITION_PRECEDING)).toBe(true);
    expect(buttons[1]!.getAttribute("title")).toBe("Maximize tile group");
    fireEvent.click(buttons[1]!);
    fireEvent.click(buttons[2]!);
    expect(onMaximize).toHaveBeenCalledTimes(1);
    expect(onCloseGroup).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("without onCloseGroup, × still closes the active tab; without onMaximize there is no □", () => {
    const onClose = vi.fn();
    narrow(420, { onClose });
    expect(screen.queryByRole("button", { name: /tile group$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Close docs/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reads ⧉ Restore tile group while maximized", () => {
    narrow(420, { onMaximize: vi.fn(), maximized: true });
    const restore = screen.getByRole("button", { name: "Restore tile group" });
    expect(restore.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Maximize tile group" })).toBeNull();
  });

  it('alone in its scope, □ is disabled with the title "Nothing else to hide"', () => {
    const onMaximize = vi.fn();
    narrow(420, { onMaximize, canMaximize: false });
    const button = screen.getByRole("button", { name: "Maximize tile group" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("title")).toBe("Nothing else to hide");
    fireEvent.click(button);
    expect(onMaximize).not.toHaveBeenCalled();
  });

  it("under 420 px folds □ into ⋯ beside –, and keeps ⋯ and ×; at 420 □ is a button", async () => {
    const onMaximize = vi.fn();
    const onCloseGroup = vi.fn();
    const { unmount } = narrow(419, {
      onMaximize,
      onCloseGroup,
      onMinimize: vi.fn(),
      tileMenu: <div role="menuitem">Own</div>,
    });
    expect(screen.queryByRole("button", { name: "Maximize tile group" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Minimize tile group" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close tile group" })).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: /^More for/ }), {
      button: 0,
      ctrlKey: false,
    });
    expect(await screen.findByRole("menuitem", { name: "Minimize group" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Maximize tile group" }));
    expect(onMaximize).toHaveBeenCalledTimes(1);
    unmount();
    narrow(420, { onMaximize, onCloseGroup, tileMenu: <div role="menuitem">Own</div> });
    expect(screen.getByRole("button", { name: "Maximize tile group" })).toBeTruthy();
  });

  it.each([
    [250, 1, "+3"],
    [300, 1, "+3"],
    [420, 3, "+1"],
  ])("at %i px shows %i tab(s) and folds the rest into %s", (width, shown, more) => {
    narrow(width);
    expect(shownTabs()).toHaveLength(shown);
    expect(screen.getByRole("button", { name: `${more.slice(1)} more tabs` }).textContent).toBe(
      more,
    );
  });

  it("always shows the active tab, even past what fits", () => {
    const tabs = [tab(1), tab(2), tab(3), tab(4)];
    narrow(300, { tabs, activeKey: tabs[3].key });
    expect(shownTabs().map((t) => t.getAttribute("aria-label"))).toEqual(["docs/plans/tab-4.md"]);
  });

  const waitingTab = (name: string): TileTab => ({
    key: `agent:acme:core/${name}`,
    kind: "agent",
    name,
    waiting: true,
    badge: <span data-testid={`mark-${name}`} />,
  });

  it("at 250 px with three waiting tabs and the active one last, keeps the active one; +N says who waits", async () => {
    const tabs = [waitingTab("dev"), waitingTab("qa"), waitingTab("ux"), tab(1)];
    narrow(250, { tabs, activeKey: tab(1).key });
    expect(shownTabs().map((t) => t.getAttribute("aria-label"))).toEqual(["docs/plans/tab-1.md"]);
    const more = screen.getByRole("button", { name: "3 more tabs, 3 waiting for you" });
    expect(more.querySelector("[data-tile-tab-more-waiting]")).not.toBeNull();
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
      "dev, waiting for you",
      "qa, waiting for you",
      "ux, waiting for you",
    ]);
    // Each row wears the one "?" mark, whatever badge its tab carries.
    expect(items.every((item) => item.querySelector("[data-tile-tab-waiting]"))).toBe(true);
    expect(items.every((item) => item.querySelector("[data-tile-tab-more-needs-name]"))).toBe(true);
  });

  it("+N keeps a folded crashed or offline agent's mark on its row and says so", async () => {
    const problemTab = (name: string, problem: "crashed" | "offline"): TileTab => ({
      key: `agent:acme:core/${name}`,
      kind: "agent",
      name,
      problem,
    });
    const tabs = [tab(1), problemTab("qa", "offline"), problemTab("dev", "crashed")];
    narrow(250, { tabs, activeKey: tab(1).key });
    const more = screen.getByRole("button", { name: "2 more tabs, 2 crashed or offline" });
    expect(more.querySelector("[data-tile-tab-more-problem]")?.getAttribute("data-mark")).toBe(
      "crashed",
    );
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
      "qa, machine offline",
      "dev, crashed",
    ]);
    expect(items[1].querySelector('[data-tile-tab-problem="crashed"]')).not.toBeNull();
  });

  it("folds by what is measured: a wide tab takes the room two would, and +N says who waits", () => {
    const tabs = [tab(1), tab(2), tab(3), waitingTab("dev")];
    narrow(420, { tabs });
    expect(shownTabs().map((t) => t.getAttribute("aria-label"))).toEqual([
      "docs/plans/tab-1.md",
      "docs/plans/tab-2.md",
      "docs/plans/tab-3.md",
    ]);
    expect(screen.getByRole("button", { name: "1 more tabs, 1 waiting for you" })).toBeTruthy();
  });

  it("+N lists the folded tabs and picks one through onSelect", async () => {
    const onSelect = vi.fn();
    const tabs = [tab(1), tab(2), tab(3)];
    narrow(300, { tabs, onSelect });
    fireEvent.pointerDown(screen.getByRole("button", { name: "2 more tabs" }), {
      button: 0,
      ctrlKey: false,
    });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["tab-2.md", "tab-3.md"]);
    fireEvent.click(items[1]);
    expect(onSelect).toHaveBeenCalledWith(tabs[2].key);
  });

  it("draws every tab and no +N outside a tile", () => {
    bar({ tabs: [tab(1), tab(2), tab(3), tab(4)], activeKey: tab(1).key });
    expect(shownTabs()).toHaveLength(4);
    expect(screen.queryByRole("button", { name: /more tabs/ })).toBeNull();
  });
});

/** What `styles/tile-focus.css` declares for `prop` on `el`. */
const focusCss = (el: Element, prop: string) => declared("src/styles/tile-focus.css", el, prop);

describe("TileTabFrame in the tile host", () => {
  const counts = bodyCounts();
  const renderBody = (key: string, context: TileBodyContext) => (
    <FakeBody tileKey={key} context={context} counts={counts} />
  );
  const SHELL = "tab_7F3e";

  function Window({
    cells,
    node = leaf(DOC.key),
    focused,
  }: {
    cells: CellTabsMap;
    node?: MosaicNode;
    focused?: string | null;
  }) {
    const view: TileTabsView = {
      cells,
      describe: (key) => ({ key, kind: tileKindOf(key) ?? "shell", name: key }),
      onSelect: vi.fn(),
      onClose: vi.fn(),
      focused,
    };
    return (
      <TileTabsContext.Provider value={view}>
        <TileHost
          node={node}
          renderBody={renderBody}
          wrapBody={TileTabFrame}
          cellTabs={cells}
          onSizesCommit={vi.fn()}
        />
      </TileTabsContext.Provider>
    );
  }

  it("a one-tab tile shows its bar; a second tab changes the bar only and keeps the body node", () => {
    const one: CellTabsMap = new Map();
    const view = render(<Window cells={one} />);
    const body = screen.getByTestId(`body-${DOC.key}`);
    const frame = body.closest("[data-tile-frame]") as HTMLElement;
    expect(within(frame).getAllByRole("tab")).toHaveLength(1);
    counts.reset();

    act(() => view.rerender(<Window cells={openTab(one, DOC.key, SHELL)} />));

    expect(screen.getByTestId(`body-${DOC.key}`)).toBe(body);
    expect(counts.mounts[DOC.key]).toBeUndefined();
    expect(counts.unmounts[DOC.key]).toBeUndefined();
    // The shown tab's frame draws the cell's bar with both tabs; the first body is now hidden.
    const shown = within(screen.getByTestId(`body-${SHELL}`).closest("[data-tile-frame]")!);
    expect(shown.getAllByRole("tab").map((t) => t.getAttribute("aria-label"))).toEqual([
      DOC.key,
      SHELL,
    ]);
    expect(shown.getByRole("tab", { name: SHELL }).getAttribute("aria-selected")).toBe("true");
    expect(body.getAttribute("data-visible")).toBe("false");
  });

  it("a tab dragged along the bar repaints the bar only: no body renders or remounts", () => {
    const rendered = vi.fn();
    const Body = ({ tileKey }: { tileKey: string }) => {
      rendered(tileKey);
      return <div data-testid={`counted-${tileKey}`} />;
    };
    const cells = openTab(new Map(), DOC.key, SHELL);
    const view: TileTabsView = {
      cells,
      describe: (key) => ({ key, kind: tileKindOf(key) ?? "shell", name: key }),
      onSelect: vi.fn(),
      onClose: vi.fn(),
    };
    render(
      <TileTabsContext.Provider value={view}>
        <TileHost
          node={leaf(DOC.key)}
          renderBody={(key) => <Body tileKey={key} />}
          wrapBody={TileTabFrame}
          cellTabs={cells}
          onSizesCommit={vi.fn()}
        />
      </TileTabsContext.Provider>,
    );
    const body = screen.getByTestId(`counted-${SHELL}`);
    rendered.mockClear();
    act(() =>
      setTileDragView({
        source: { kind: "tab", cell: DOC.key, key: SHELL },
        name: SHELL,
        point: { x: 0, y: 0 },
        tiles: [],
        zone: null,
        gap: { cell: DOC.key, index: 0 },
      }),
    );
    const frame = within(body.closest("[data-tile-frame]") as HTMLElement);
    expect(
      frame.getByRole("tab", { name: DOC.key }).closest<HTMLElement>("[data-tile-tab]")!.dataset
        .tileTabSlid,
    ).toBe("");
    act(() => setTileDragView(null));
    expect(rendered).not.toHaveBeenCalled();
    expect(screen.getByTestId(`counted-${SHELL}`)).toBe(body);
  });

  it("draws a pin in the pane with no tab bar, as a region named for it, and keeps its body", () => {
    const PIN = "doc:acme:core/pinned.md";
    const pins = new Set([PIN]);
    const one: CellTabsMap = new Map();
    const view: TileTabsView = {
      cells: one,
      describe: (key) => ({ key, kind: tileKindOf(key) ?? "shell", name: key }),
      onSelect: vi.fn(),
      onClose: vi.fn(),
      menuOf: () => <DropdownMenuItem>Split right</DropdownMenuItem>,
    };
    // The workbench's one body layer and the pane's place beside the tiles.
    const layer = document.body.appendChild(document.createElement("div"));
    const slot = document.body.appendChild(document.createElement("div"));
    const Pinned = ({ node, overlay }: { node: MosaicNode; overlay: string | null }) => (
      <TileTabsContext.Provider value={view}>
        <TileHost
          node={node}
          renderBody={renderBody}
          wrapBody={TileTabFrame}
          cellTabs={one}
          pins={pins}
          paneKey={overlay}
          paneSlot={slot}
          bodyLayer={layer}
          onSizesCommit={vi.fn()}
        />
      </TileTabsContext.Provider>
    );
    const page = render(<Pinned node={leaf(DOC.key)} overlay={PIN} />);
    const body = screen.getByTestId(`body-${PIN}`);
    expect(layer.contains(body)).toBe(true);
    const overlay = body.closest("[data-tile-pane]") as HTMLElement;
    // No tab, close, drag or tile menu: those act on a tile the tree holds.
    expect(within(overlay).queryByTestId("tile-tab-bar")).toBeNull();
    expect(within(overlay).queryByRole("tab")).toBeNull();
    expect(within(overlay).queryByRole("button")).toBeNull();
    expect(within(overlay).getByRole("region", { name: PIN })).toBeTruthy();
    // Placed in the tree, the same body takes its tab bar.
    counts.reset();
    act(() => page.rerender(<Pinned node={row(DOC.key, PIN)} overlay={null} />));
    expect(screen.getByTestId(`body-${PIN}`)).toBe(body);
    expect(counts.mounts[PIN]).toBeUndefined();
    expect(layer.contains(body)).toBe(true);
    const frame = body.closest("[data-tile-frame]") as HTMLElement;
    expect(within(frame).getByRole("tab", { name: PIN })).toBeTruthy();
  });

  it("makes each body its tab's panel, labelled by its tab in its own frame", () => {
    const one: CellTabsMap = new Map();
    const view = render(<Window cells={one} />);
    act(() => view.rerender(<Window cells={openTab(one, DOC.key, SHELL)} />));
    const ids = new Set<string>();
    for (const key of [DOC.key, SHELL]) {
      const panel = screen.getByTestId(`body-${key}`).closest('[role="tabpanel"]') as HTMLElement;
      const frame = panel.closest("[data-tile-frame]") as HTMLElement;
      const tab = frame.querySelector(`[id="${panel.getAttribute("aria-labelledby")}"]`)!;
      expect(tab.getAttribute("aria-label")).toBe(key);
      expect(tab.getAttribute("aria-controls")).toBe(panel.id);
      ids.add(panel.id);
    }
    // No two elements share an id, though each frame draws the cell's whole bar.
    const all = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(all).size).toBe(all.length);
    expect(ids.size).toBe(2);
  });

  it("marks the focused tile's frames only, and its selected tab alone takes the accent", () => {
    const NOTES = "doc:acme:core/notes.md";
    const cells = openTab(new Map(), DOC.key, SHELL);
    const view = render(<Window cells={cells} node={row(DOC.key, NOTES)} focused={NOTES} />);
    const frameOf = (key: string) =>
      screen.getByTestId(`body-${key}`).closest("[data-tile-frame]") as HTMLElement;
    // Every frame of the focused cell says so; no frame of another cell does.
    // The board's cell shows the shell, its first tab never drawn.
    expect(frameOf(SHELL).dataset.tileFrame).toBe(DOC.key);
    expect(frameOf(NOTES).hasAttribute("data-tile-focused")).toBe(true);
    expect(frameOf(SHELL).hasAttribute("data-tile-focused")).toBe(false);
    act(() => view.rerender(<Window cells={cells} node={row(DOC.key, NOTES)} focused={DOC.key} />));
    expect(frameOf(SHELL).hasAttribute("data-tile-focused")).toBe(true);
    expect(frameOf(NOTES).hasAttribute("data-tile-focused")).toBe(false);
    act(() => view.rerender(<Window cells={cells} node={row(DOC.key, NOTES)} focused={null} />));
    expect(document.querySelectorAll("[data-tile-focused]")).toHaveLength(0);

    // The stylesheet: every selected tab is a raised fill in an even 1 px ring, never a line along
    // one edge; the focused tile's takes the focus colour, and its bar is tinted with it.
    act(() => view.rerender(<Window cells={cells} node={row(DOC.key, NOTES)} focused={NOTES} />));
    const tab = (key: string) => within(frameOf(key)).getByRole("tab", { selected: true });
    const bar = (key: string) => within(frameOf(key)).getByTestId("tile-tab-bar");
    for (const key of [NOTES, SHELL]) {
      expect(focusCss(tab(key), "background-color")).toBe("var(--cs-tab-fill)");
      expect(focusCss(tab(key), "box-shadow")).toBe("var(--cs-tab-ring)");
    }
    // Light: the surfaces sit close together, so the ring carries the tab.
    expect(focusCss(tab(NOTES), "--cs-tab-ring")).toBe(
      "inset 0 0 0 1px color-mix(in srgb, var(--ring) 80%, var(--foreground))",
    );
    expect(focusCss(tab(SHELL), "--cs-tab-ring")).toBe(
      "inset 0 0 0 1px color-mix(in srgb, var(--foreground) 70%, transparent)",
    );
    expect(focusCss(tab(SHELL), "--cs-tab-fill")).toBe("var(--background)");
    for (const key of [NOTES, SHELL]) {
      expect(tab(key).className).toMatch(/(^|\s)h-6(\s|$)/);
      expect(tab(key).className).toMatch(/(^|\s)rounded-\[6px\](\s|$)/);
      expect(tab(key).className).not.toMatch(/rounded-t-|border-t|-mb-px/);
    }
    expect(focusCss(bar(NOTES), "background-color")).toContain("var(--ring)");
    expect(focusCss(bar(SHELL), "background-color")).toBeUndefined();
  });

  it("raises a dark theme's selected tabs and tints the focused tile's with the accent", () => {
    // Set before the render: jsdom's selector cache does not see a later theme change.
    document.documentElement.classList.add("dark");
    try {
      const NOTES = "doc:acme:core/notes.md";
      const cells = openTab(new Map(), DOC.key, SHELL);
      render(<Window cells={cells} node={row(DOC.key, NOTES)} focused={NOTES} />);
      const tab = (key: string) =>
        within(
          screen.getByTestId(`body-${key}`).closest("[data-tile-frame]") as HTMLElement,
        ).getByRole("tab", { selected: true });
      expect(focusCss(tab(NOTES), "--cs-tab-ring")).toBe(
        "inset 0 0 0 1px color-mix(in srgb, var(--ring) 55%, transparent)",
      );
      expect(focusCss(tab(NOTES), "--cs-tab-fill")).toBe(
        "color-mix(in srgb, var(--ring) 14%, var(--theme-surface-viewer-raised))",
      );
      expect(focusCss(tab(SHELL), "--cs-tab-ring")).toBe(
        "inset 0 0 0 1px color-mix(in srgb, var(--foreground) 15%, transparent)",
      );
      expect(focusCss(tab(SHELL), "--cs-tab-fill")).toBe("var(--theme-surface-viewer-raised)");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });
});
