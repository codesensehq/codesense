// SPDX-License-Identifier: MIT
/**
 * + New tab on a tile's bar, with the tiles flag on: a button named "New tab" that says it opens a
 * dialog and whether it is open. Enter, Space or a click opens the menu anchored to it, listing
 * exactly Agent…, Terminal, File… (Markdown or HTML), Inbox and Notes with the footer "Joins this
 * tile as a tab", and no Diff, Dashboard or Story page row. A pick focuses the tile and lands there
 * as its front, focused tab; Esc closes the menu and hands focus back to +. ⌥⇧⌘N opens the same
 * menu on the focused tile. The window's own cell tabs drive the bar (`useCellTabs`); only the
 * opens are spied.
 */
import { act, render, screen, waitFor, within } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({ on: true, focused: null as string | null }));
const opens = vi.hoisted(() => ({
  key: vi.fn((_team: string, _key: string) => true),
  shell: vi.fn(async (_team: string, _target: unknown) => true),
  agent: vi.fn(async (_team: string, _target: unknown, _agent: string) => true),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => tiles.on,
  focusedTabTileOf: () => tiles.focused,
  openKeyInTiles: opens.key,
}));
vi.mock("@/features/viewer/lib/tile-new-shell", () => ({
  openNewShellInTile: opens.shell,
  openNewAgentInTile: opens.agent,
}));
const AGENTS = vi.hoisted(() => [
  {
    key: "acme/default/reviewer",
    name: "reviewer",
    runtime: "claude",
    scope: "team",
    org: "acme",
    team: "default",
    archived: false,
  },
]);
vi.mock("@/features/agents/lib/agent-names", async (actual) => ({
  ...(await actual<typeof import("@/features/agents/lib/agent-names")>()),
  useAgentRows: () => ({ rows: AGENTS, error: null }),
}));

import { useCellTabs } from "@/features/shell/components/use-cell-tabs";
import { registerNewDocHost, type NewDocTarget } from "@/features/dashboard/lib/new-doc-host";
import {
  openFocusedTileNewTab,
  requestNewTabMenu,
  useTileNewTabRequest,
} from "@/features/viewer/lib/tile-new-tab-request";
import { useOrgStore } from "@/shared/stores/org-store";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { TileTabFrame, TileTabsContext } from "./tile-tab-frame";

const TEAM = "acme:default";
const PLAN = "doc:acme:default/plan.md";
const BOARD = "doc:acme:default/board.html";

function Tile({ tileKey = PLAN, scopeId }: { tileKey?: string; scopeId?: string }) {
  const { view } = useCellTabs(TEAM, scopeId);
  return (
    <TileTabsContext.Provider value={view}>
      <TileTabFrame tileKey={tileKey}>
        <div>body</div>
      </TileTabFrame>
    </TileTabsContext.Provider>
  );
}

const plus = () => screen.getByRole("button", { name: "New tab" });
const menu = () => screen.getByRole("dialog");
const rowNames = () =>
  within(menu())
    .getAllByRole("button")
    .map((b) => b.getAttribute("data-new-tab-row"))
    .filter(Boolean);
const row = (label: string) =>
  within(menu())
    .getAllByRole("button")
    .find((b) => b.getAttribute("data-new-tab-row") === label)!;
const focusedTile = () => focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused;

beforeEach(() => {
  tiles.on = true;
  tiles.focused = null;
  opens.key.mockClear();
  opens.shell.mockClear();
  opens.agent.mockClear();
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  // Notes opens a note as its own tab: the active one here.
  useViewerStore.setState({
    notes: [{ id: "n1", title: "One", pinned: false, lastOpenedAt: 1 }],
    activeNoteId: "n1",
  });
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs.getState().update(TEAM, () => new Map([[PLAN, { keys: [PLAN], active: PLAN }]]));
  useTileFocus.setState({ byTeam: {} });
  useTileNewTabRequest.setState({ request: null });
  useUiStore.setState({ fileQuickOpenOpen: false });
});
afterEach(() => {
  useTileNewTabRequest.setState({ request: null });
});

describe("+ New tab in a shown workspace's own tree (a slot area's)", () => {
  const SCOPE = `${TEAM}|w1`;

  it("lists only what opens into that tree: the built-ins", async () => {
    render(<Tile scopeId={SCOPE} />);
    await userEvent.click(plus());
    expect(rowNames()).toEqual([
      "Browser",
      "Inbox",
      "Notes",
      "Agents",
      "Settings",
      "Machines",
      "Docs",
    ]);
    expect(menu()).toHaveTextContent("Joins this tile as a tab");
  });

  it("a pick focuses the tile in that tree and opens the key there, not in the team's", async () => {
    render(<Tile scopeId={SCOPE} />);
    await userEvent.click(plus());
    await userEvent.click(row("Notes"));
    expect(focusOfTeam(useTileFocus.getState().byTeam, SCOPE).focused).toBe(PLAN);
    expect(focusedTile()).toBeNull();
    await waitFor(() => expect(opens.key).toHaveBeenCalledWith(SCOPE, "notes:n1"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the New group at the top of the team tile's menu", () => {
  const create = vi.fn();
  let unregister = () => {};
  const withHost = (target: Partial<NewDocTarget> = {}) => {
    unregister = registerNewDocHost(TEAM, {
      target: () => ({ dir: "/c/docs", label: "docs", readOnly: null, ...target }),
      create,
      onlyMeDefault: false,
      onlyMeOffFor: null,
    });
  };
  beforeEach(() => create.mockClear());
  afterEach(() => unregister());

  it("has none until the team's tree is there", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    expect(within(menu()).queryByRole("group", { name: /^New in/ })).toBeNull();
  });

  it("leads with the types, Folder and Other file…, and File… stays below it", async () => {
    withHost();
    render(<Tile />);
    await userEvent.click(plus());
    const group = within(menu()).getByRole("group", { name: "New in docs" });
    expect(group).toHaveTextContent("New in docs");
    expect(
      within(group)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Markdown doc", "Excalidraw drawing", "Folder", "Other file…"]);
    expect(rowNames()).toContain("File…");
    // The group comes first in the menu.
    expect(menu().querySelector("[data-new-tab-row]")).toBe(
      group.querySelector("[data-new-tab-row]"),
    );
  });

  it("a pick creates in the folder shown and closes the menu", async () => {
    withHost();
    render(<Tile />);
    await userEvent.click(plus());
    await userEvent.click(row("New Excalidraw drawing"));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: "excalidraw" }), {
      dir: "/c/docs",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a folder that can't take files says why, and its rows are disabled", async () => {
    withHost({ readOnly: "Installed files are read-only" });
    render(<Tile />);
    await userEvent.click(plus());
    const group = within(menu()).getByRole("group", { name: "New in docs" });
    expect(group).toHaveTextContent("Installed files are read-only");
    await userEvent.click(row("New Markdown doc"));
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("a shown workspace's own tree has none", async () => {
    withHost();
    render(<Tile scopeId={`${TEAM}|w1`} />);
    await userEvent.click(plus());
    expect(within(menu()).queryByRole("group", { name: /^New in/ })).toBeNull();
  });
});

describe("+ New tab on a tile's bar", () => {
  it("is a button named New tab that opens a dialog, expanded only while it is open", async () => {
    render(<Tile />);
    expect(plus()).toHaveAttribute("aria-haspopup", "dialog");
    expect(plus()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(plus());
    expect(plus()).toHaveAttribute("aria-expanded", "true");
    expect(menu()).toBeInTheDocument();
  });

  it("lists exactly the kinds a tile takes, in order, with the footer and no Diff row", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    expect(rowNames()).toEqual([
      "Agent…",
      "Terminal",
      "File…",
      "Browser",
      "Inbox",
      "Notes",
      "Agents",
      "Settings",
      "Machines",
      "Docs",
    ]);
    expect(within(menu()).queryByText(/diff/i)).toBeNull();
    expect(row("File…")).toHaveTextContent("Markdown or HTML");
    expect(menu()).toHaveTextContent("Joins this tile as a tab");
  });

  it("shows a row's existing key where it has one", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    expect(row("Terminal")).toHaveAttribute("aria-keyshortcuts");
    expect(row("File…")).toHaveAttribute("aria-keyshortcuts");
    expect(row("Notes")).not.toHaveAttribute("aria-keyshortcuts");
  });

  it("has no Dashboard… or Story page… row until a tile can open them", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    expect(within(menu()).queryByText(/dashboard/i)).toBeNull();
    expect(within(menu()).queryByText(/story page/i)).toBeNull();
  });

  it("opens on Enter and on Space", async () => {
    render(<Tile />);
    plus().focus();
    await userEvent.keyboard("{Enter}");
    expect(menu()).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    plus().focus();
    await userEvent.keyboard(" ");
    expect(menu()).toBeInTheDocument();
  });

  it("Esc closes it and hands focus back to +", async () => {
    render(<Tile />);
    plus().focus();
    await userEvent.keyboard("{Enter}");
    expect(menu().contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(plus()).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(plus());
  });
});

describe("a + New tab pick lands in that tile", () => {
  it("Terminal: a new shell as the tile's front tab, the tile focused first", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    await userEvent.click(row("Terminal"));
    expect(focusedTile()).toBe(PLAN);
    expect(opens.shell).toHaveBeenCalledExactlyOnceWith(TEAM, { cell: PLAN });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Agent…: lists the agents, and the one picked launches into the tile", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    await userEvent.click(row("Agent…"));
    await userEvent.click(within(menu()).getByRole("button", { name: /reviewer/ }));
    expect(focusedTile()).toBe(PLAN);
    expect(opens.agent).toHaveBeenCalledExactlyOnceWith(
      TEAM,
      { cell: PLAN },
      "acme/default/reviewer",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Inbox and Notes open their tab through the one landing path", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    await userEvent.click(row("Notes"));
    await waitFor(() => expect(opens.key).toHaveBeenLastCalledWith(TEAM, "notes:n1"));
    await userEvent.click(plus());
    await userEvent.click(row("Inbox"));
    expect(opens.key).toHaveBeenLastCalledWith(TEAM, "inbox:acme");
    expect(focusedTile()).toBe(PLAN);
  });

  it("File… opens the file quick open, whose pick lands in the tile focused", async () => {
    render(<Tile />);
    await userEvent.click(plus());
    await userEvent.click(row("File…"));
    expect(focusedTile()).toBe(PLAN);
    expect(useUiStore.getState().fileQuickOpenOpen).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("⌥⇧⌘N", () => {
  it("opens the focused tile's same + New tab menu", () => {
    tiles.focused = PLAN;
    render(<Tile />);
    act(() => {
      expect(openFocusedTileNewTab(TEAM)).toBe(true);
    });
    expect(plus()).toHaveAttribute("aria-expanded", "true");
    expect(rowNames()).toContain("Agent…");
    // Taken once.
    expect(useTileNewTabRequest.getState().request).toBeNull();
  });

  it("leaves another tile's menu shut", () => {
    useTileCellTabs.getState().update(
      TEAM,
      () =>
        new Map([
          [PLAN, { keys: [PLAN], active: PLAN }],
          [BOARD, { keys: [BOARD], active: BOARD }],
        ]),
    );
    render(<Tile tileKey={BOARD} />);
    act(() => requestNewTabMenu(TEAM, PLAN));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(plus()).toHaveAttribute("aria-expanded", "false");
  });

  it("opens nothing with the flag off", () => {
    tiles.on = false;
    tiles.focused = PLAN;
    render(<Tile />);
    act(() => {
      expect(openFocusedTileNewTab(TEAM)).toBe(false);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
