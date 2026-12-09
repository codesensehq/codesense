// SPDX-License-Identifier: MIT
/**
 * A shell tab whose session no workspace holds any more shows the ended bar with Restart and
 * Close, after a short wait, never a blank body.
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-new-shell", () => ({ openNewShellInTile: shell.open }));

import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { terminalTabNameOf } from "@/features/viewer/lib/tab-names-by-session";

import { GONE_AFTER_MS, EndedShellBody, useShellGone } from "./ended-shell-body";

const TEAM = "acme:default";
const KEY = "shell-mcp-1";
const CELL = "doc:acme:default/board.html";
const OTHER = "doc:acme:default/other.md";

beforeEach(() => {
  vi.useFakeTimers();
  // A shell that opens joins the tile after its last tab, as a new one does.
  shell.open.mockReset().mockImplementation(async (team: string, target: { cell: string }) => {
    useTileCellTabs.getState().update(team, (c) => {
      const held = c.get(target.cell)!;
      return new Map(c).set(target.cell, {
        keys: [...held.keys, "shell-new"],
        active: "shell-new",
      });
    });
    return true;
  });
  useViewerStore.setState({
    workspaces: { [TEAM]: [{ id: "w1", kind: "generic", cwd: "/w1" }] } as never,
  });
  useViewerStore.setState({
    terminalLayout: { ...useViewerStore.getState().terminalLayout, hydrated: true },
  });
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[CELL, { keys: [CELL, KEY, OTHER], active: KEY }]]));
});
afterEach(() => vi.useRealTimers());

describe("useShellGone", () => {
  it("calls a tab with no home gone only after the wait, once the layout loaded", () => {
    const { result } = renderHook(() => useShellGone(KEY, false));
    expect(result.current).toBe(false);
    act(() => void vi.advanceTimersByTime(GONE_AFTER_MS));
    expect(result.current).toBe(true);
  });

  it("never calls a homed tab gone", () => {
    const { result } = renderHook(() => useShellGone(KEY, true));
    act(() => void vi.advanceTimersByTime(GONE_AFTER_MS * 2));
    expect(result.current).toBe(false);
  });

  it("waits for the layout to load", () => {
    useViewerStore.setState({
      terminalLayout: { ...useViewerStore.getState().terminalLayout, hydrated: false },
    });
    const { result } = renderHook(() => useShellGone(KEY, false));
    act(() => void vi.advanceTimersByTime(GONE_AFTER_MS * 2));
    expect(result.current).toBe(false);
  });
});

describe("EndedShellBody", () => {
  it("shows Ended with Restart and Close, and Close takes the tab out of its tile", () => {
    render(<EndedShellBody teamKey={TEAM} tabId={KEY} />);
    expect(screen.getByText("Ended")).toBeTruthy();
    fireEvent.click(screen.getByTestId("terminal-ended-close"));
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get(CELL)?.keys).toEqual([CELL, OTHER]);
  });

  it("Restart starts a new shell with the ended one's name, folder and workspace, in its slot", async () => {
    const layout = useViewerStore.getState().terminalLayout;
    useViewerStore.setState({
      terminalLayout: {
        ...layout,
        byKey: {
          [workspaceKey(TEAM, { id: "w1" })]: {
            tabs: [{ id: KEY, sessionId: KEY, name: "Trevor's terminal", cwd: "/w1/sub" }],
          },
        },
      },
    } as never);
    render(<EndedShellBody teamKey={TEAM} tabId={KEY} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("terminal-ended-restart"));
    });
    expect(shell.open).toHaveBeenCalledWith(
      TEAM,
      { cell: CELL },
      { name: "Trevor's terminal", cwd: "/w1/sub", workspaceId: "w1" },
    );
    // The new shell sits where the ended one was, and the ended one is gone.
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get(CELL)?.keys).toEqual([
      CELL,
      "shell-new",
      OTHER,
    ]);
  });

  it("Restart still knows the shell after its layout dropped the tab", async () => {
    const layout = useViewerStore.getState().terminalLayout;
    const listing = (tabs: unknown[]) =>
      useViewerStore.setState({
        terminalLayout: { ...layout, byKey: { [workspaceKey(TEAM, { id: "w1" })]: { tabs } } },
      } as never);
    listing([{ id: KEY, sessionId: KEY, name: "Build", cwd: "/w1/sub" }]);
    // Its tab face reads the name while the layout lists it.
    expect(terminalTabNameOf(KEY)).toBe("Build");
    listing([]);
    render(<EndedShellBody teamKey={TEAM} tabId={KEY} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("terminal-ended-restart"));
    });
    expect(shell.open).toHaveBeenCalledWith(
      TEAM,
      { cell: CELL },
      { name: "Build", cwd: "/w1/sub", workspaceId: "w1" },
    );
  });

  it("keeps the tab and says the restart failed when no shell opened", async () => {
    shell.open.mockResolvedValue(false);
    render(<EndedShellBody teamKey={TEAM} tabId={KEY} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("terminal-ended-restart"));
    });
    expect(screen.getByText("Restart failed")).toBeTruthy();
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get(CELL)?.keys).toEqual([CELL, KEY, OTHER]);
  });
});
