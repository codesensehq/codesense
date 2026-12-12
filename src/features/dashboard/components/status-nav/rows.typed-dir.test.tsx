// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const send = vi.hoisted(() => ({ text: vi.fn() }));
vi.mock("@/shared/lib/send-to-terminal", () => ({ sendTextToTerminal: send.text }));
const entry = vi.hoisted(() => ({
  resolve: vi.fn(async (dir: string) => `${dir}/index.html`),
  title: vi.fn(async (_dir: string): Promise<string | null> => null),
}));
vi.mock("@/features/dashboard/lib/dashboard-entry", () => ({
  resolveDashboardEntry: entry.resolve,
  readDashboardTitle: entry.title,
}));

import type { FlatNavItem } from "@/features/dashboard/lib/flatten-nav-tree";
import { renderRow, type RowInteractionModel } from "./rows";

// A folder with a manifest is one dashboard file in the list: no chevron, a click opens its
// entry page, and it still expands, by ⌥-click or the file menu, to show its files.

const DIR = "/ctx/content/demo-board";

function dirItem(has_manifest: boolean, expanded = false): FlatNavItem {
  return {
    type: "generic-dir",
    entry: {
      name: "demo-board",
      path: DIR,
      is_dir: true,
      extension: null,
      size: null,
      ...(has_manifest ? { has_manifest } : {}),
    },
    depth: 0,
    expanded,
  };
}

function model(over: Partial<RowInteractionModel> = {}): RowInteractionModel {
  return {
    teamKey: "acme:web",
    selectedPath: null,
    onFileSelect: vi.fn(),
    onContextMenu: vi.fn(),
    toggleExpand: vi.fn(),
    toggleGenericExpand: vi.fn(),
    statusPopoverOpenMap: new Map(),
    setStatusPopoverOpen: vi.fn(),
    activeTeam: "web",
    onTogglePinnedSection: vi.fn(),
    onPinnedSelect: vi.fn(),
    onPinnedUnpin: vi.fn(),
    onPinnedContextMenu: vi.fn(),
    ...over,
  };
}

beforeEach(() => {
  send.text.mockReset();
  entry.resolve.mockClear();
  entry.title.mockReset().mockResolvedValue(null);
});

describe("a folder with a manifest, as a row", () => {
  it("draws the dashboard file icon with its own chevron for its files, and is not a folder row", () => {
    const { container } = render(renderRow(dirItem(true), model()));
    expect(container.querySelector('[data-file-kind="dashboard"]')).not.toBeNull();
    expect(container.querySelector('[data-file-kind="folder"]')).toBeNull();
    // Its chevron shows or hides its files; the row itself still opens its entry.
    const chevron = screen.getByRole("button", { name: "Show demo-board's files" });
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("demo-board")).toBeInTheDocument();
  });

  it("reads the manifest's title, else the folder's name", async () => {
    entry.title.mockResolvedValue("Sales board");
    render(renderRow(dirItem(true), model()));
    expect(await screen.findByText("Sales board")).toBeInTheDocument();
    expect(screen.queryByText("demo-board")).toBeNull();
  });

  it("opens its entry page on a click, and expands nothing", async () => {
    const cb = model();
    render(renderRow(dirItem(true), cb));
    fireEvent.click(screen.getByText("demo-board"));
    await waitFor(() => expect(cb.onFileSelect).toHaveBeenCalledWith(`${DIR}/index.html`));
    expect(cb.toggleGenericExpand).not.toHaveBeenCalled();
  });

  it("opens the entry the manifest names", async () => {
    entry.resolve.mockResolvedValueOnce(`${DIR}/pages/main.html`);
    const cb = model();
    render(renderRow(dirItem(true), cb));
    fireEvent.click(screen.getByText("demo-board"));
    await waitFor(() => expect(cb.onFileSelect).toHaveBeenCalledWith(`${DIR}/pages/main.html`));
  });

  it("toggles its contents from its chevron and → / ←, without opening", () => {
    const cb = model();
    render(renderRow(dirItem(true), cb));
    fireEvent.click(screen.getByRole("button", { name: "Show demo-board's files" }));
    expect(cb.toggleGenericExpand).toHaveBeenCalledWith(DIR);
    fireEvent.keyDown(screen.getByText("demo-board"), { key: "ArrowRight" });
    expect(cb.toggleGenericExpand).toHaveBeenCalledTimes(2);
    // ← on a folded row has nothing to hide.
    fireEvent.keyDown(screen.getByText("demo-board"), { key: "ArrowLeft" });
    expect(cb.toggleGenericExpand).toHaveBeenCalledTimes(2);
    expect(entry.resolve).not.toHaveBeenCalled();
    expect(cb.onFileSelect).not.toHaveBeenCalled();
  });

  it("puts its path in the active session on ⌥-click, without opening", () => {
    const cb = model();
    render(renderRow(dirItem(true), cb));
    fireEvent.click(screen.getByText("demo-board"), { altKey: true });
    expect(send.text).toHaveBeenCalledWith(DIR);
    expect(cb.toggleGenericExpand).not.toHaveBeenCalled();
    expect(cb.onFileSelect).not.toHaveBeenCalled();
  });

  it("answers the file menu with the folder's own path", () => {
    const cb = model();
    render(renderRow(dirItem(true), cb));
    fireEvent.contextMenu(screen.getByText("demo-board"));
    expect(cb.onContextMenu).toHaveBeenCalledWith(expect.anything(), DIR);
  });

  it("leaves a folder without one as today's folder row", () => {
    const cb = model();
    const { container } = render(renderRow(dirItem(false), cb));
    expect(container.querySelector('[data-file-kind="folder"]')).not.toBeNull();
    fireEvent.click(screen.getByText("demo-board"));
    expect(cb.toggleGenericExpand).toHaveBeenCalledWith(DIR);
    expect(cb.onFileSelect).not.toHaveBeenCalled();
  });
});

describe("the nav's click grammar, on a file row", () => {
  const FILE = "/ctx/content/notes/plan.md";
  const fileItem: FlatNavItem = {
    type: "generic-file",
    entry: { name: "plan.md", path: FILE, is_dir: false, extension: "md", size: 10 },
    depth: 0,
  } as FlatNavItem;

  it("a click peeks (selects); ⌘-click, ↵ and a double click go there; ⌥-click inserts the path", () => {
    const onFileDoubleClick = vi.fn();
    const cb = model({ onFileDoubleClick });
    render(renderRow(fileItem, cb));
    const row = screen.getByText("plan.md");
    fireEvent.click(row);
    expect(cb.onFileSelect).toHaveBeenCalledWith(FILE);
    fireEvent.click(row, { metaKey: true });
    expect(onFileDoubleClick).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onFileDoubleClick).toHaveBeenCalledTimes(2);
    fireEvent.doubleClick(row);
    expect(onFileDoubleClick).toHaveBeenCalledTimes(3);
    fireEvent.click(row, { altKey: true });
    expect(send.text).toHaveBeenCalledWith(FILE);
    expect(cb.onFileSelect).toHaveBeenCalledTimes(1);
  });
});
