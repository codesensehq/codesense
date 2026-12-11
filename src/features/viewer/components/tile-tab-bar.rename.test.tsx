// SPDX-License-Identifier: MIT
/**
 * Rename in place on a tile's tab bar: F2 on a focused tab, or a shell's or an agent's menu row
 * Rename…, edits the name with the text selected; Return keeps the new name and Esc restores the
 * old one, focus back on the tab either way. Only the label changes, through the bar's
 * `onRename`. A double-click never renames: it reveals the tab's workspace (`onRevealTab`).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useTabRenameRequestStore } from "@/features/viewer/lib/terminal-tab-keys";

const tiles = vi.hoisted(() => ({ on: true }));
// Only the tiles switch is this test's: the rest stays real, so a module that registers with
// tile-key-actions when it loads (pane-workspaces' undo bindings) still finds what it needs.
vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => tiles.on,
}));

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

function bar(
  onRename = vi.fn(),
  onRevealTab = vi.fn(),
  canRename = (key: string) => key !== DOC.key,
) {
  render(
    <TooltipProvider>
      <TileTabBar
        tabs={[SHELL, AGENT, DOC]}
        activeKey={SHELL.key}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        onRename={onRename}
        canRename={canRename}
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
  const f2 = (name: string) => {
    act(() => screen.getByRole("tab", { name }).focus());
    act(() => void expect(renameFocusedTileTab()).toBe(true));
  };

  it("F2 on a focused shell tab edits its name with the text selected; Return keeps it", () => {
    const onRename = bar();
    f2("Terminal 2");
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
    f2("default/dev · acme");
    expect(field().value).toBe("dev");
    fireEvent.change(field(), { target: { value: "reviewer" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
    expect(nameOf(AGENT).textContent).toBe("dev");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "default/dev · acme" }));
  });

  it("F2 on a focused file tab edits its name too", () => {
    const onRename = bar(vi.fn(), vi.fn(), () => true);
    f2("plan.md");
    expect(field().value).toBe("plan.md");
    fireEvent.change(field(), { target: { value: "roadmap.md" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onRename).toHaveBeenCalledExactlyOnceWith(DOC.key, "roadmap.md");
  });

  it("F2 is no tile rename with the flag off", () => {
    bar();
    tiles.on = false;
    act(() => screen.getByRole("tab", { name: "Terminal 2" }).focus());
    expect(renameFocusedTileTab()).toBe(false);
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
  });

  it("a double-click on any tab, on its name or off it, reveals it and renames nothing", () => {
    const onReveal = vi.fn();
    const onRename = bar(vi.fn(), onReveal);
    fireEvent.doubleClick(nameOf(SHELL));
    fireEvent.doubleClick(screen.getByRole("tab", { name: "default/dev · acme" }));
    fireEvent.doubleClick(nameOf(DOC));
    fireEvent.doubleClick(screen.getByRole("tab", { name: "plan.md" }));
    expect(screen.queryByRole("textbox", { name: "Tab name" })).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
    expect(onReveal.mock.calls).toEqual([[SHELL.key], [AGENT.key], [DOC.key], [DOC.key]]);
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
