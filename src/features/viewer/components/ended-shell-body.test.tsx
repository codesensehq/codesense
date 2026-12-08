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
import { useViewerStore } from "@/shared/stores/viewer-store";

import { GONE_AFTER_MS, EndedShellBody, useShellGone } from "./ended-shell-body";

const TEAM = "acme:default";
const KEY = "shell-mcp-1";
const CELL = "doc:acme:default/board.html";

beforeEach(() => {
  vi.useFakeTimers();
  shell.open.mockReset().mockResolvedValue(true);
  useViewerStore.setState({
    terminalLayout: { ...useViewerStore.getState().terminalLayout, hydrated: true },
  });
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[CELL, { keys: [CELL, KEY], active: KEY }]]));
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
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get(CELL)?.keys).toEqual([CELL]);
  });

  it("Restart starts a new shell in the same tile, then drops the ended tab", async () => {
    render(<EndedShellBody teamKey={TEAM} tabId={KEY} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("terminal-ended-restart"));
    });
    expect(shell.open).toHaveBeenCalledWith(TEAM, { cell: CELL });
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get(CELL)?.keys).toEqual([CELL]);
  });

  it("keeps the tab and says the restart failed when no shell opened", async () => {
    shell.open.mockResolvedValue(false);
    render(<EndedShellBody teamKey={TEAM} tabId={KEY} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("terminal-ended-restart"));
    });
    expect(screen.getByText("Restart failed")).toBeTruthy();
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get(CELL)?.keys).toEqual([CELL, KEY]);
  });
});
