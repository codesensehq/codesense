// SPDX-License-Identifier: MIT
/**
 * The tab menu's and the tile menu's move rows: a tab's has Split Right, Split Down and Move to
 * and never the Pinned edge row; a tile's Move to rows show their keys only on a one-tab tile,
 * and its Pinned edge row is drawn only while a pin slot is registered and the tile has one tab,
 * with the slot's text for that tab. A file's tab ends its moves with Move to New Window, which
 * a shell's and an agent's show disabled, with why.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { registerPinEdge, resetPinEdgeForTests } from "@/features/viewer/lib/pin-edge-slot";
import type { MoveRow } from "@/features/viewer/lib/tile-menu-moves";

const moves = vi.hoisted(() => ({
  rows: [] as MoveRow[],
  pin: vi.fn(),
  move: vi.fn(),
  split: vi.fn(),
  moveTile: vi.fn(),
  /** The tile's one tab, as `pinKeyOf` reads it; null for a tile of more tabs. */
  pinKey: (cell: string): string | null => cell,
}));
const windows = vi.hoisted(() => ({ move: vi.fn(async () => null) }));
vi.mock("@/shared/windows/move-commands", async (actual) => ({
  ...(await actual<typeof import("@/shared/windows/move-commands")>()),
  moveItemToNewWindow: windows.move,
}));
vi.mock("@/features/viewer/lib/tile-menu-moves", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-menu-moves")>()),
  moveRowsOf: () => moves.rows,
  pinKeyOf: (_team: string, cell: string) => moves.pinKey(cell),
  pinTileToEdge: moves.pin,
  moveTileTab: moves.move,
  splitTileTab: moves.split,
  moveWholeTile: moves.moveTile,
}));

import { resetNotFoundForTests, setNotFound } from "@/shared/stores/not-found-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { MoveToRows, TabMoveItems, TileMoveItems } from "./tile-move-menu";

const TEAM = "acme:default";
const PLAN = "doc:acme:default/plan.md";

const row = (label: string, key: MoveRow["key"], disabled = false): MoveRow => ({
  label,
  to: { tileId: PLAN, side: "center" },
  key,
  disabled,
});

function menu(items: ReactNode) {
  return render(
    <DropdownMenu open>
      <DropdownMenuTrigger asChild>
        <button type="button">open</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>{items}</DropdownMenuContent>
    </DropdownMenu>,
  );
}

afterEach(() => {
  resetPinEdgeForTests();
  moves.pinKey = (cell) => cell;
  vi.clearAllMocks();
});

describe("the tab menu's moves", () => {
  it("has Split Right, Split Down and Move to, and no Pinned edge row", () => {
    registerPinEdge({
      row: () => ({ explanation: "Keeps plan.md one click away", hint: null, full: false }),
      pin: async () => "pinned",
    });
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    expect(screen.getByRole("menuitem", { name: "Split Right" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Split Down" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Move to" })).toBeTruthy();
    expect(screen.queryByText(/Pinned edge/)).toBeNull();
  });

  it("Split Right splits the tab off to the right", () => {
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey="term-1" />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Split Right" }));
    expect(moves.split).toHaveBeenCalledWith(TEAM, PLAN, "term-1", "right");
  });
});

describe("the Move to rows", () => {
  it("draws each row's key when it has one, and runs its move", () => {
    moves.rows = [row("notes.md's tile", "left"), row("New tile, right", null, true)];
    menu(<MoveToRows teamKey={TEAM} cell={PLAN} what={{ kind: "tile" }} />);
    const tile = screen.getByRole("menuitem", { name: "notes.md's tile" });
    expect(tile.getAttribute("aria-keyshortcuts")).toMatch(/ArrowLeft/);
    expect(tile.textContent).toMatch(/←/);
    const right = screen.getByRole("menuitem", { name: "New tile, right" });
    expect(right.getAttribute("aria-keyshortcuts")).toBeNull();
    expect(right.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(tile);
    expect(moves.moveTile).toHaveBeenCalledWith(TEAM, PLAN, { tileId: PLAN, side: "center" });
  });

  it("draws no key for a row that has none (a tile of two tabs)", () => {
    moves.rows = [row("notes.md's tile", null)];
    menu(<MoveToRows teamKey={TEAM} cell={PLAN} what={{ kind: "tile" }} />);
    const tile = screen.getByRole("menuitem", { name: "notes.md's tile" });
    expect(tile.getAttribute("aria-keyshortcuts")).toBeNull();
  });
});

describe("the tile menu", () => {
  it("draws no Pinned edge row while no pin slot is registered", () => {
    moves.rows = [];
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(screen.getByRole("menuitem", { name: "Move to" })).toBeTruthy();
    expect(screen.queryByText(/Pinned edge/)).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("ends with the Pinned edge row, its text the slot's, and a click pins the tile", () => {
    const row = vi.fn(() => ({
      explanation: "Keeps plan.md one click away on the right edge; up to 3 pins",
      hint: "Pinned holds 3: choose one to unpin",
      full: false,
    }));
    registerPinEdge({ row, pin: async () => "pinned" });
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(row).toHaveBeenCalledWith(PLAN);
    const pinned = screen.getByRole("menuitem", { name: "Pinned edge" });
    expect(pinned.getAttribute("aria-haspopup")).toBeNull();
    expect(screen.getByText(/one click away on the right edge/).id).toBe(
      pinned.getAttribute("aria-describedby"),
    );
    fireEvent.click(pinned);
    expect(moves.pin).toHaveBeenCalledWith(TEAM, PLAN);
  });

  it("draws no Pinned edge row for a tile of more tabs", () => {
    moves.rows = [];
    moves.pinKey = () => null;
    const row = vi.fn(() => ({ explanation: "Keeps it", hint: null, full: false }));
    registerPinEdge({ row, pin: async () => "pinned" });
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(screen.queryByText(/Pinned edge/)).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
    expect(row).not.toHaveBeenCalled();
  });

  it("reads the row for the tile's one tab when that tab is not the cell's id", () => {
    moves.pinKey = () => "term-1";
    const row = vi.fn(() => ({ explanation: "Keeps term-1", hint: null, full: false }));
    registerPinEdge({ row, pin: async () => "pinned" });
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(row).toHaveBeenCalledWith("term-1");
    expect(row).not.toHaveBeenCalledWith(PLAN);
  });

  it("with the bar full, shows the slot's hint and pins nothing", () => {
    const pin = vi.fn(async () => "cancelled" as const);
    registerPinEdge({
      row: () => ({
        explanation: "Keeps it",
        hint: "The right bar holds 64 pins. Unpin one to add another.",
        full: true,
      }),
      pin,
    });
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    const pinned = screen.getByRole("menuitem", { name: "Pinned edge" });
    expect(pinned.getAttribute("aria-haspopup")).toBeNull();
    expect(pinned.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("The right bar holds 64 pins. Unpin one to add another.")).toBeTruthy();
    fireEvent.click(pinned);
    expect(pin).not.toHaveBeenCalled();
  });
});

describe("the tab menu's Move to New Window", () => {
  const ROOT = "/home/me/work/acme/default/content";
  const item = { kind: "tab", team: TEAM, id: `${ROOT}/plan.md` };
  const newWindow = () => screen.getByRole("menuitem", { name: "Move to New Window" });

  beforeEach(() => {
    useOrgStore.setState({
      orgs: [{ slug: "acme", org_root: "/home/me/work/acme", teams: [] }] as never,
    });
  });
  afterEach(() => {
    useOrgStore.setState({ orgs: [] });
    useViewerStore.setState({ editingDirtyPaths: {} });
    resetNotFoundForTests();
  });

  it("shows disabled, with why, for a tab whose file is gone, and moves nothing", () => {
    setNotFound("group-1", [{ ref: PLAN, path: "acme:default/plan.md" }]);
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    expect(newWindow().getAttribute("aria-disabled")).toBe("true");
    expect(newWindow()).toHaveAccessibleDescription("Its file is gone: nothing to move");
    fireEvent.click(newWindow());
    expect(windows.move).not.toHaveBeenCalled();
  });

  it("ends a file tab's moves, and moves its file's item to a new window", () => {
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    const names = screen.getAllByRole("menuitem").map((each) => each.textContent);
    expect(names.at(-1)).toBe("Move to New Window");
    fireEvent.click(newWindow());
    expect(windows.move).toHaveBeenCalledExactlyOnceWith(item);
  });

  it("shows disabled, with the reason, for a file with an unsaved edit", () => {
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: [item.id] } });
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    expect(newWindow().getAttribute("aria-disabled")).toBe("true");
    expect(newWindow()).toHaveAccessibleDescription(
      "Couldn’t move plan.md: it has an unsaved edit; finish or discard it first",
    );
  });

  it.each([
    ["a shell", "term-1"],
    ["an agent", "agent:acme:default/dev"],
  ])("shows disabled for %s, with why, and moves nothing", (_, key) => {
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={key} />);
    expect(newWindow().getAttribute("aria-disabled")).toBe("true");
    expect(newWindow()).toHaveAccessibleDescription(
      "Agents and terminals move with their workspace (Open in New Window on the workspace)",
    );
    fireEvent.click(newWindow());
    expect(windows.move).not.toHaveBeenCalled();
  });

  it("is not on a dashboard's tab", () => {
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey="dashboard:team:acme:default/board" />);
    expect(screen.queryByRole("menuitem", { name: "Move to New Window" })).toBeNull();
  });
});
