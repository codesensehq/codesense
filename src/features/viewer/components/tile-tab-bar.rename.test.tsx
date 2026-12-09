// SPDX-License-Identifier: MIT
/**
 * Rename in place on a tile's tab bar: a double-click on a shell's or an agent's tab name, F2 on
 * its focused tab, or its menu's Rename… row edits the name with the text selected; Return keeps
 * the new name and Esc restores the old one, focus back on the tab either way. Only the label
 * changes, through the bar's `onRename`. A file tab has no rename.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useTabRenameRequestStore } from "@/features/viewer/lib/terminal-tab-keys";

const tiles = vi.hoisted(() => ({ on: true }));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({ tileKeysOn: () => tiles.on }));

import { canRenameTileTab, renameFocusedTileTab } from "@/features/viewer/lib/tile-tab-rename";

import { TileTabRenameItem } from "./tile-move-menu";
import { TileTabBar, type TileTab } from "./tile-tab-bar";

const SHELL: TileTab = { key: "term-1", kind: "shell", name: "Terminal 2" };
const AGENT: TileTab = {
  key: "agent:acme:default/dev",
  kind: "agent",
  name: "dev",
  fullName: "default/dev · acme",
};
const DOC: TileTab = { key: "doc:acme:default/plan.md", kind: "file", name: "plan.md" };

function bar(onRename = vi.fn(), onRevealTab = vi.fn()) {
  render(
    <TooltipProvider>
      <TileTabBar
        tabs={[SHELL, AGENT, DOC]}
        activeKey={SHELL.key}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        onRename={onRename}
        canRename={(key) => key !== DOC.key}
        onRevealTab={onRevealTab}
        menuOf={(key) => canRenameTileTab(key) && <TileTabRenameItem tabKey={key} />}
      />
    </TooltipProvider>,
  );
  return onRename;
}

const field = () => screen.getByRole("textbox", { name: "Tab name" }) as HTMLInputElement;
const nameOf = (tab: TileTab) =>
  document.querySelector(`[data-tile-tab="${tab.key}"] [data-tile-tab-name]`)!;
const selected = (input: HTMLInputElement) =>
  input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);

afterEach(() => {
  tiles.on = true;
  useTabRenameRequestStore.setState({ request: null });
});

describe("rename in place on a tile tab", () => {
  it("a double-click on a shell's name edits it with the text selected; Return keeps it", () => {
    const onRename = bar();
    fireEvent.doubleClick(nameOf(SHELL));
    expect(field().value).toBe("Terminal 2");
    expect(selected(field())).toBe("Terminal 2");
    expect(document.activeElement).toBe(field());
    fireEvent.change(field(), { target: { value: "  build  " } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onRename).toHaveBeenCalledExactlyOnceWith(SHELL.key, "build");
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Terminal 2" }));
  });

  it("Esc restores the old name and renames nothing", () => {
    const onRename = bar();
    fireEvent.doubleClick(nameOf(AGENT));
    expect(field().value).toBe("dev");
    fireEvent.change(field(), { target: { value: "reviewer" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
    expect(nameOf(AGENT).textContent).toBe("dev");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "default/dev · acme" }));
  });

  it("F2 on a focused agent tab edits its name", () => {
    const onRename = bar();
    act(() => screen.getByRole("tab", { name: "default/dev · acme" }).focus());
    act(() => void expect(renameFocusedTileTab()).toBe(true));
    expect(field().value).toBe("dev");
    fireEvent.change(field(), { target: { value: "reviewer" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onRename).toHaveBeenCalledExactlyOnceWith(AGENT.key, "reviewer");
  });

  it("F2 is no tile rename on a file tab, nor with the flag off", () => {
    bar();
    act(() => screen.getByRole("tab", { name: "plan.md" }).focus());
    expect(renameFocusedTileTab()).toBe(false);
    tiles.on = false;
    act(() => screen.getByRole("tab", { name: "Terminal 2" }).focus());
    expect(renameFocusedTileTab()).toBe(false);
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
  });

  it("a file tab's name does not edit on a double-click", () => {
    const onRename = bar();
    fireEvent.doubleClick(nameOf(DOC));
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("a double-click on a file tab's pill reveals it, whether on its name or off it", () => {
    const onReveal = vi.fn();
    bar(vi.fn(), onReveal);
    fireEvent.doubleClick(nameOf(DOC));
    fireEvent.doubleClick(screen.getByRole("tab", { name: "plan.md" }));
    expect(onReveal).toHaveBeenCalledTimes(2);
    expect(onReveal).toHaveBeenCalledWith(DOC.key);
  });

  it("a double-click on a shell's or an agent's pill renames it and reveals nothing", () => {
    const onReveal = vi.fn();
    bar(vi.fn(), onReveal);
    fireEvent.doubleClick(nameOf(SHELL));
    expect(field().value).toBe("Terminal 2");
    fireEvent.keyDown(field(), { key: "Escape" });
    fireEvent.doubleClick(screen.getByRole("tab", { name: "default/dev · acme" }));
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("a shell's or an agent's menu has Rename…, which edits in place; a file's has none", async () => {
    bar();
    fireEvent.contextMenu(screen.getByRole("tab", { name: "plan.md" }));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(screen.getByRole("tab", { name: "Terminal 2" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Rename…/ }));
    // The edit opens once the menu has closed, with focus in it.
    const input = (await screen.findByRole("textbox", { name: "Tab name" })) as HTMLInputElement;
    expect(input.value).toBe("Terminal 2");
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
