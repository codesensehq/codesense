// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { itemStableKey, renderRow, type RowInteractionModel } from "./rows";
import type { FlatNavItem } from "@/features/dashboard/lib/flatten-nav-tree";
import { buildStoryRef, buildTree } from "@/shared/lib/pipeline-graph/test-fixtures/derived-tree";
import { useStatusTaxonomyStore } from "@/shared/stores/status-taxonomy-store";
import type { StatusState } from "@/tauri/commands";

const TAXONOMY: StatusState[] = [
  { id: "todo", label: "To Do", color: "#8899aa", icon: "Circle", order: 0, role: "not_started" },
];

afterEach(() => {
  useStatusTaxonomyStore.getState().resetForTest();
});

function rowModel(over: Partial<RowInteractionModel> = {}): RowInteractionModel {
  return {
    teamKey: "acme:team",
    selectedPath: null,
    onFileSelect: vi.fn(),
    onContextMenu: vi.fn(),
    toggleExpand: vi.fn(),
    toggleGenericExpand: vi.fn(),
    statusPopoverOpenMap: new Map(),
    setStatusPopoverOpen: vi.fn(),
    activeTeam: null,
    onTogglePinnedSection: vi.fn(),
    onPinnedSelect: vi.fn(),
    onPinnedUnpin: vi.fn(),
    onPinnedContextMenu: vi.fn(),
    ...over,
  };
}

const pendingItem: FlatNavItem = {
  type: "doc",
  filePath: "/repo/b.md",
  label: "b",
  depth: 0,
  installed: false,
  pending: true,
};
const storyItem: FlatNavItem = {
  type: "story",
  story: buildStoryRef("b.md", { absolutePath: "/repo/b.md", status: "todo" }),
  depth: 0,
  isReady: false,
  blockedBy: [],
};

/** The list's row wrapper, keyed as `VirtualList` keys it (`getKey` = `itemStableKey`). */
function Row({ item, cb }: { item: FlatNavItem; cb: RowInteractionModel }) {
  return <div data-testid="row">{renderRow(item, cb)}</div>;
}
const list = (item: FlatNavItem, cb: RowInteractionModel) => (
  <div>
    <Row key={itemStableKey(item)} item={item} cb={cb} />
  </div>
);

describe("pending rows", () => {
  it("an unparsed file shares its story's key, so the parse swaps it in the same row", () => {
    useStatusTaxonomyStore.getState().setStates(TAXONOMY);
    expect(itemStableKey(pendingItem)).toBe(itemStableKey(storyItem));
    const cb = rowModel({ onStatusChange: vi.fn() });
    const { rerender } = render(list(pendingItem, cb));
    const row = screen.getByTestId("row");
    expect(row.querySelector(".animate-pulse")).toBeNull();
    rerender(list(storyItem, cb));
    expect(screen.getByTestId("row")).toBe(row);
  });

  it("an unparsed file shows its name and opens, with no badge or move action", () => {
    const onFileSelect = vi.fn();
    const slot = vi.fn(() => <button type="button">More</button>);
    render(renderRow(pendingItem, rowModel({ onFileSelect, moveActionSlot: slot })));
    fireEvent.click(screen.getByText("b"));
    expect(onFileSelect).toHaveBeenCalledWith("/repo/b.md");
    expect(slot).not.toHaveBeenCalled();
  });

  const folder = (pending: boolean): FlatNavItem => ({
    type: "folder-header",
    node: { ...buildTree("later", { dirPath: "later", absoluteDirPath: "/repo/later" }), pending },
    depth: 0,
    expanded: false,
    total: 0,
    done: 0,
  });

  it("a folder not listed yet spins only while reading, and shows — once the read ends", () => {
    const failedDirPath = null;
    const { rerender } = render(
      renderRow(folder(true), rowModel({ read: { reading: true, failedDirPath } })),
    );
    const slot = screen.getByTestId("nav-folder-pending");
    expect(slot.querySelector("svg")?.getAttribute("class")).toContain("motion-safe:animate-spin");
    rerender(renderRow(folder(true), rowModel({ read: { reading: false, failedDirPath } })));
    expect(screen.getByTestId("nav-folder-pending")).toHaveTextContent("—");
    expect(screen.getByTestId("nav-folder-pending").querySelector("svg")).toBeNull();
    rerender(renderRow(folder(false), rowModel({ read: { reading: true, failedDirPath } })));
    expect(screen.queryByTestId("nav-folder-pending")).toBeNull();
  });

  it("the folder a read couldn't read says so, with Retry", () => {
    const onRetry = vi.fn();
    const toggleExpand = vi.fn();
    render(
      renderRow(
        folder(false),
        rowModel({ toggleExpand, read: { reading: false, failedDirPath: "/repo/later", onRetry } }),
      ),
    );
    expect(screen.getByTestId("nav-folder-read-failed")).toHaveTextContent("Couldn't read");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(toggleExpand).not.toHaveBeenCalled();
  });

  it("Details pending is a plain heading whose count isn't announced", () => {
    render(
      renderRow(
        {
          type: "stage-group",
          depth: 0,
          key: "pending",
          label: "Details pending",
          count: 3,
          collapsed: false,
        },
        rowModel(),
      ),
    );
    const heading = screen.getByTestId("nav-stage-group-pending");
    expect(heading).toHaveTextContent("Details pending");
    expect(screen.getByText("3")).toHaveAttribute("aria-hidden", "true");
  });
});
