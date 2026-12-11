// SPDX-License-Identifier: MIT
/**
 * The tab menu's and the tile menu's move rows: a tab's has Split Right, Split Down and Move to
 * and never the Pinned edge row; a tile's Move to rows show their keys only on a one-tab tile,
 * and its Pinned edge row is drawn only while a pin slot is registered and the tile has one tab,
 * with the slot's text for that tab. A file's tab ends its moves with Move to New Window, which
 * a shell's and an agent's show disabled, with why. A tile's Move group ▸ has the window-manager
 * note directly under it and moves the group each way it can go; Even out sizes runs the ⌥⌘= key's
 * own handler, and Close tile closes the whole tile. A tab's Expand, Full width and Full height
 * toggle its tile that way, the one shown now reading Restore the layout.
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
  windowRows: [] as Array<{ label: string; windowLabel: string; fileId: string }>,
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
  windowMoveRowsOf: async () => moves.windowRows,
}));

const keys = vi.hoisted(() => ({
  /** The ways the group can move, as `canMoveGroup` reads them. */
  ways: [] as string[],
  moveGroup: vi.fn(),
  /** The ways the group can span, as `canSpanGroup` reads them. */
  spans: [] as string[],
  spanGroup: vi.fn(),
  even: vi.fn(),
  view: vi.fn(),
  close: vi.fn(async () => true),
  /** The group's name, as `groupNameOfTile` reads it; null for a tile that is no named group. */
  groupName: null as string | null,
  lock: vi.fn(() => true),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  canMoveGroup: (_team: string, _cell: string, way: string) => keys.ways.includes(way),
  moveGroup: keys.moveGroup,
  canSpanGroup: (_team: string, _cell: string, way: string) => keys.spans.includes(way),
  spanGroup: keys.spanGroup,
  evenOutTiles: keys.even,
  toggleTileExpand: keys.view,
  closeTileIn: keys.close,
  groupNameOfTile: () => keys.groupName,
  setGroupLocked: keys.lock,
}));

import { restorePlatform, setPlatform } from "@/test/platform";
import { resetNotFoundForTests, setNotFound } from "@/shared/stores/not-found-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileExpand } from "@/shared/stores/tile-expand";
import { useTileGroupNames } from "@/features/viewer/lib/tile-group-names";
import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  EvenOutItem,
  MoveToRows,
  groupKeysNote,
  MoveGroupRows,
  SpanGroupRows,
  TabMoveItems,
  TileMoveItems,
} from "./tile-move-menu";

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
  keys.ways = [];
  keys.spans = [];
  moves.pinKey = (cell) => cell;
  moves.windowRows = [];
  keys.groupName = null;
  useTileGroupNames.setState({ locked: {} });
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

describe("the tab menu's Expand, Full width and Full height", () => {
  afterEach(() => {
    useTileExpand.setState({ byTeam: {} });
    restorePlatform();
  });

  it("lists each with its key, and toggles the tab's tile that way", () => {
    setPlatform("MacIntel");
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    const width = screen.getByRole("menuitem", { name: "Full width" });
    const height = screen.getByRole("menuitem", { name: "Full height" });
    expect(screen.getByRole("menuitem", { name: "Expand" }).textContent).toMatch(/⇧M$/);
    expect(width.textContent).toMatch(/⇧→$/);
    expect(height.getAttribute("aria-keyshortcuts")).toMatch(/ArrowDown/);
    fireEvent.click(width);
    expect(keys.view).toHaveBeenCalledWith(TEAM, PLAN, "width");
  });

  it("reads Restore the layout on the way the tile is shown now", () => {
    useTileExpand.setState({ byTeam: { [TEAM]: { cell: PLAN, mode: "height" } } });
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    expect(screen.queryByRole("menuitem", { name: "Full height" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Full width" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore the layout" }));
    expect(keys.view).toHaveBeenCalledWith(TEAM, PLAN, "height");
  });
});

describe("the Expand rows of a tile a slot area's workspace holds", () => {
  const OWN = `${TEAM}|w1`;

  afterEach(() => {
    useTileExpand.setState({ byTeam: {} });
    useViewerStore.setState({ workspaceTileLayout: {} } as never);
  });

  it("read and toggle that workspace's own tree, not the team's", () => {
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: "w1", kind: "generic", cwd: "/w1", status: "ready" }] },
      workspaceTileLayout: {
        [OWN]: {
          kind: "split",
          axis: "row",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: PLAN },
          ],
          sizes: [50, 50],
        },
      },
    } as never);
    useTileExpand.setState({
      byTeam: { [TEAM]: { cell: PLAN, mode: "width" }, [OWN]: { cell: PLAN, mode: "height" } },
    });
    menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    expect(screen.getByRole("menuitem", { name: "Full width" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore the layout" }));
    expect(keys.view).toHaveBeenCalledWith(OWN, PLAN, "height");
  });
});

describe("the tile menu's Lock group", () => {
  it("locks a named group, after Undo layout change and before Close tile", () => {
    keys.groupName = "Plans";
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    const lock = screen.getByRole("menuitem", { name: "Lock group" });
    expect(lock.previousElementSibling?.textContent).toMatch(/^Undo layout change/);
    expect(lock.nextElementSibling?.textContent).toMatch(/^Close tile/);
    fireEvent.click(lock);
    expect(keys.lock).toHaveBeenCalledWith(TEAM, PLAN, true);
  });

  it("offers Unlock group on a locked group, and none of the rows the lock refuses", () => {
    keys.groupName = "Plans";
    keys.ways = ["left"];
    useTileGroupNames.setState({ locked: { [TEAM]: { [PLAN]: true } } });
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    for (const name of ["Rename group…", "Move to", "Move group", "Close tile", "Lock group"]) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }
    expect(screen.getByRole("menuitem", { name: "Span" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Unlock group" }));
    expect(keys.lock).toHaveBeenCalledWith(TEAM, PLAN, false);
  });

  it("is not offered on a tile that is no named group", () => {
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(screen.queryByRole("menuitem", { name: "Lock group" })).toBeNull();
  });
});

describe("the tile menu's Close tile", () => {
  it("closes the whole tile", () => {
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Close tile" }));
    expect(keys.close).toHaveBeenCalledWith(TEAM, PLAN);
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

describe("the tile menu's Move group and Even out sizes", () => {
  afterEach(restorePlatform);

  it("lists Move group, the note directly under it, then Even out sizes with ⌥⌘= and Undo layout change", () => {
    setPlatform("MacIntel");
    keys.ways = ["left"];
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    const move = screen.getByRole("menuitem", { name: "Move group" });
    const text =
      "⌃⌘⌥ chords may be taken by window-manager apps (e.g. Rectangle); rebindable in Settings › Shortcuts";
    expect(groupKeysNote()).toBe(text);
    const note = screen.getByText(text);
    expect(move.nextElementSibling).toBe(note);
    expect(move.getAttribute("aria-describedby")).toBe(note.id);
    const span = screen.getByRole("menuitem", { name: "Span" });
    expect(note.nextElementSibling).toBe(span);
    const even = screen.getByRole("menuitem", { name: "Even out sizes" });
    expect(span.nextElementSibling).toBe(even);
    expect(even.textContent).toMatch(/⌘⌥=$/);
    // Undo layout change follows, with its key: no status line offers it any more (SV-TW-331).
    const undo = screen.getByRole("menuitem", { name: "Undo layout change" });
    expect(even.nextElementSibling).toBe(undo);
    expect(undo.textContent).toMatch(/⌘⌥Z$/);
    const close = screen.getByRole("menuitem", { name: "Close tile" });
    expect(undo.nextElementSibling).toBe(close);
    expect(screen.queryByRole("menuitem", { name: "Minimize group" })).toBeNull();
    expect(close.textContent).toMatch(/⌘⇧⌥W$/);
    expect(screen.queryByRole("menuitem", { name: /Swap/ })).toBeNull();
  });

  it("has no note off macOS, where the ⌃⌘ chords never fire", () => {
    setPlatform("Win32");
    keys.ways = ["left"];
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(groupKeysNote()).toBeNull();
    expect(screen.queryByText(/window-manager/)).toBeNull();
    const move = screen.getByRole("menuitem", { name: "Move group" });
    expect(move.getAttribute("aria-describedby")).toBeNull();
  });

  it("disables Move group on a group with nowhere to go", () => {
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    const move = screen.getByRole("menuitem", { name: "Move group" });
    expect(move.getAttribute("aria-disabled")).toBe("true");
  });

  it("draws each way with its ⌃⌥⌘+arrow, disables a way it can't go, and moves the group", () => {
    keys.ways = ["left", "down"];
    menu(<MoveGroupRows teamKey={TEAM} cell={PLAN} />);
    const left = screen.getByRole("menuitem", { name: "Left" });
    expect(left.getAttribute("aria-keyshortcuts")).toMatch(/Control\+.*Alt\+.*ArrowLeft/);
    expect(screen.getByRole("menuitem", { name: "Right" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Up" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Down" }));
    expect(keys.moveGroup).toHaveBeenCalledWith(TEAM, PLAN, "down");
  });

  it("draws each span way with its ⌃⌘+arrow, disables a way with nothing to span, and spans", () => {
    keys.spans = ["right"];
    menu(<SpanGroupRows teamKey={TEAM} cell={PLAN} />);
    const right = screen.getByRole("menuitem", { name: "Right" });
    expect(right.getAttribute("aria-keyshortcuts")).toMatch(
      /Control\+Meta\+ArrowRight|Meta\+Control\+ArrowRight/,
    );
    expect(screen.getByRole("menuitem", { name: "Left" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(right);
    expect(keys.spanGroup).toHaveBeenCalledWith(TEAM, PLAN, "right");
  });

  it("disables Span on a group with nothing to span into", () => {
    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(screen.getByRole("menuitem", { name: "Span" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("Even out sizes runs the key's handler", () => {
    menu(<EvenOutItem teamKey={TEAM} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Even out sizes" }));
    expect(keys.even).toHaveBeenCalledWith(TEAM);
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

describe("the rows a slot area's workspace tree can't do yet", () => {
  const OWN = `${TEAM}|w1`;
  const workspaceTree = {
    [OWN]: {
      kind: "split",
      axis: "row",
      children: [
        { kind: "leaf", id: "w1" },
        { kind: "leaf", id: PLAN },
      ],
      sizes: [50, 50],
    },
  };

  beforeEach(() => {
    useOrgStore.setState({
      orgs: [{ slug: "acme", org_root: "/home/me/work/acme", teams: [] }] as never,
    });
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: "w1", kind: "generic", cwd: "/w1", status: "ready" }] },
      workspaceTileLayout: {},
    } as never);
    registerPinEdge({
      row: () => ({ explanation: "Keeps plan.md one click away", hint: null, full: false }),
      pin: async () => "pinned",
    });
    moves.windowRows = [{ label: "Window 2: Alpha", windowLabel: "sat-1", fileId: "default" }];
  });
  afterEach(() => {
    useOrgStore.setState({ orgs: [] });
    useViewerStore.setState({ workspaceTileLayout: {} } as never);
  });

  /** Opens the menu's Move to ▸ and waits for its window rows to be read. */
  async function openMoveTo() {
    const moveTo = screen.getByRole("menuitem", { name: "Move to" });
    moveTo.focus();
    fireEvent.keyDown(moveTo, { key: "ArrowRight" });
    await screen.findByRole("menu", { name: "Move to" }).catch(() => null);
    await new Promise((r) => setTimeout(r));
  }

  it.each([
    ["the team's own tree draws them", false],
    ["a workspace's own tree draws none", true],
  ])("%s: Move to New Window, a tile's window rows and Pinned edge", async (_, shown) => {
    if (shown) useViewerStore.setState({ workspaceTileLayout: workspaceTree } as never);
    const tab = menu(<TabMoveItems teamKey={TEAM} cell={PLAN} tabKey={PLAN} />);
    expect(!!screen.queryByRole("menuitem", { name: "Move to New Window" })).toBe(!shown);
    tab.unmount();

    menu(<TileMoveItems teamKey={TEAM} cell={PLAN} />);
    expect(!!screen.queryByRole("menuitem", { name: "Pinned edge" })).toBe(!shown);
    await openMoveTo();
    expect(!!screen.queryByRole("menuitem", { name: "Window 2: Alpha" })).toBe(!shown);
  });
});
