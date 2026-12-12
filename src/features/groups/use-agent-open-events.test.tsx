// SPDX-License-Identifier: MIT
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  enabled: { value: true },
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  unlisten: vi.fn(),
  show: vi.fn(),
  undo: vi.fn(),
  tryOpen: vi.fn(),
  record: vi.fn(),
  holds: vi.fn(() => true),
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => Promise.resolve(hoisted.enabled.value),
}));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: (event: string, _scope: string, handler: (e: { payload: unknown }) => void) => {
    hoisted.handlers.set(event, handler);
    return Promise.resolve(hoisted.unlisten);
  },
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  holdsTileTab: hoisted.holds,
  tileNameOf: (_team: string, key: string) => key.slice(key.lastIndexOf("/") + 1),
  openKeyInTiles: hoisted.show,
  recordTileLayoutChange: hoisted.record,
  tileLayoutOf: () => ({ root: null }),
  tryOpenKeyInTiles: hoisted.tryOpen,
  undoTileLayout: hoisted.undo,
}));
vi.mock("@/shared/lib/team-key", () => ({ getActiveTeamKey: () => "acme:core" }));

import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import {
  getStatusLineState,
  resetStatusLineForTests,
  runStatusLineAction,
} from "@/shared/stores/status-line-store";

import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import { resetAgentOpensForTests, useAgentOpensStore } from "./agent-opens-store";
import { useAgentOpenEvents } from "./use-agent-open-events";

const KEY = "dashboard:team:acme:core/board";
const opened = {
  org: "acme",
  groupId: "g1",
  tileKey: KEY,
  landing: "backgroundTab",
  agent: "dev",
  rev: 3,
};

function Host() {
  useAgentOpenEvents();
  return null;
}

beforeEach(() => {
  hoisted.enabled.value = true;
  hoisted.handlers.clear();
  vi.clearAllMocks();
  resetAgentOpensForTests();
  resetStatusLineForTests();
  useTileCellTabs.setState({ byTeam: {} });
});
afterEach(cleanup);

describe("an agent's tile_open events", () => {
  it("with the flag off listens to nothing", async () => {
    hoisted.enabled.value = false;
    render(<Host />);
    await Promise.resolve();
    await Promise.resolve();
    expect(hoisted.handlers.size).toBe(0);
  });

  it("agent-opened marks the tab and posts one line with Show and Undo", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    hoisted.handlers.get("tiles:agent-opened")!({ payload: opened });
    expect(useAgentOpensStore.getState().opens[KEY]).toEqual({
      agent: "dev",
      landing: "backgroundTab",
    });
    const { line, waiting } = getStatusLineState();
    expect(line).toMatchObject({
      kind: "offer",
      text: "dev opened board",
      action: { label: "Show" },
      secondary: { label: "Undo", keyHint: formatKeystrokeDisplay("CmdOrCtrl+Alt+Z") },
    });
    expect(waiting).toEqual([]);
    runStatusLineAction(line!.id, "secondary");
    expect(hoisted.undo).toHaveBeenCalledWith("acme:core");
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("Show opens the tile as the person's own action", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    hoisted.handlers.get("tiles:agent-opened")!({ payload: opened });
    runStatusLineAction(getStatusLineState().line!.id);
    expect(hoisted.show).toHaveBeenCalledWith("acme:core", KEY);
  });

  it("pin-first holds the open for the confirm and posts no line", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    hoisted.handlers.get("tiles:pin-first")!({
      payload: { org: "acme", groupId: "g1", tileKey: KEY, repo: "other", agent: "dev" },
    });
    expect(useAgentOpensStore.getState().pinFirst).toEqual({
      tileKey: KEY,
      repo: "other",
      agent: "dev",
    });
    expect(getStatusLineState().line).toBeNull();
  });

  it("stops listening on unmount", async () => {
    const { unmount } = render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    await Promise.resolve();
    unmount();
    expect(hoisted.unlisten).toHaveBeenCalledTimes(2);
  });

  it("a joined open adds its tab behind the agent's own tile, without focus", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    useTileCellTabs
      .getState()
      .update("acme:ops", (cells) =>
        new Map(cells).set("ws:alpha", { keys: ["ws:alpha"], active: "ws:alpha" }),
      );
    const payload = {
      ...opened,
      landing: "agentTile",
      join: true,
      cell: "ws:alpha",
      teamKey: "acme:ops",
    };
    hoisted.handlers.get("tiles:agent-opened")!({ payload });
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, "acme:ops");
    expect(cells.get("ws:alpha")).toEqual({ keys: ["ws:alpha", KEY], active: "ws:alpha" });
    expect(hoisted.tryOpen).not.toHaveBeenCalled();
    expect(hoisted.show).not.toHaveBeenCalled();
    expect(hoisted.record).toHaveBeenCalledWith(
      "acme:ops",
      { root: null },
      {
        kind: "agent",
        id: "dev",
      },
    );
    // A second open of the same key adds nothing.
    hoisted.handlers.get("tiles:agent-opened")!({ payload });
    expect(
      cellsOfTeam(useTileCellTabs.getState().byTeam, "acme:ops").get("ws:alpha")?.keys,
    ).toEqual(["ws:alpha", KEY]);
    runStatusLineAction(getStatusLineState().line!.id);
    expect(hoisted.show).toHaveBeenCalledWith("acme:ops", KEY);
  });

  it("a joined open the engine let move the view shows its tab, still without focus", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    useTileCellTabs
      .getState()
      .update("acme:ops", (cells) =>
        new Map(cells).set("ws:alpha", { keys: ["ws:alpha"], active: "ws:alpha" }),
      );
    hoisted.handlers.get("tiles:agent-opened")!({
      payload: {
        ...opened,
        landing: "agentTile",
        join: true,
        cell: "ws:alpha",
        teamKey: "acme:ops",
        activate: true,
      },
    });
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, "acme:ops");
    expect(cells.get("ws:alpha")).toEqual({ keys: ["ws:alpha", KEY], active: KEY });
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("a joined open with no cell goes to the focused tile, without focus", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    const payload = { ...opened, landing: "focusedTile", join: true, cell: null, teamKey: null };
    hoisted.handlers.get("tiles:agent-opened")!({ payload });
    // Not asked to show: it joins behind the shown tab and raises no other window.
    expect(hoisted.tryOpen).toHaveBeenCalledWith("acme:core", KEY, {
      focus: false,
      by: { kind: "agent", id: "dev" },
      activate: false,
    });
    hoisted.handlers.get("tiles:agent-opened")!({ payload: { ...payload, activate: true } });
    expect(hoisted.tryOpen).toHaveBeenLastCalledWith("acme:core", KEY, {
      focus: false,
      by: { kind: "agent", id: "dev" },
      activate: true,
    });
  });

  it("a written open adds no tab itself", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    hoisted.handlers.get("tiles:agent-opened")!({ payload: opened });
    expect(hoisted.tryOpen).not.toHaveBeenCalled();
    expect(useTileCellTabs.getState().byTeam).toEqual({});
  });

  it("leaves the person's focus alone unless the open asks for it", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    hoisted.handlers.get("tiles:agent-opened")!({ payload: opened });
    hoisted.handlers.get("tiles:agent-opened")!({ payload: { ...opened, focus: false } });
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("with focus, takes the person to the opened tile once the window holds it", async () => {
    render(<Host />);
    await vi.waitFor(() => expect(hoisted.handlers.size).toBe(2));
    // The group file the open wrote reaches the window a moment after the event.
    hoisted.holds.mockReturnValueOnce(false).mockReturnValueOnce(false);
    hoisted.handlers.get("tiles:agent-opened")!({ payload: { ...opened, focus: true } });
    expect(hoisted.show).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalledWith("acme:core", KEY));
    expect(hoisted.show).toHaveBeenCalledTimes(1);
  });
});
