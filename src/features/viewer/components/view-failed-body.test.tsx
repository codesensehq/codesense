// SPDX-License-Identifier: MIT
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clockTime } from "@/features/machines/lib/machine-file-path";

const spies = vi.hoisted(() => ({ editor: vi.fn() }));
vi.mock("@/shared/lib/open-in-editor", () => ({ openInEditorFromCwd: spies.editor }));

import { STALE_GRACE_MS, useViewProblem } from "../lib/view-problem";
import { ViewFailedBody } from "./view-failed-body";

const SINCE = Date.UTC(2026, 11, 1, 14, 2);

beforeEach(() => vi.clearAllMocks());

describe("ViewFailedBody", () => {
  it("says a view failed, with Reload as its one action", () => {
    const onReload = vi.fn();
    render(
      <ViewFailedBody
        problem={{ kind: "failed", message: "frame crashed" }}
        filePath="/c/team/board.html"
        onReload={onReload}
      />,
    );
    const body = screen.getByRole("group", { name: "This view failed to load." });
    expect(body.getAttribute("data-tile-problem")).toBe("view-failed");
    expect(screen.getByTestId("tile-problem-headline").textContent).toBe(
      "This view failed to load.",
    );
    expect(screen.getByTestId("view-failed-detail").textContent).toBe("frame crashed");
    expect(screen.getByRole("img", { name: "Error" })).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Reload"]);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it("says since when a view stopped updating, with a hollow dot, Reload and Open source file", () => {
    const onReload = vi.fn();
    render(
      <ViewFailedBody
        problem={{ kind: "stale", sinceMs: SINCE }}
        filePath="/c/team/board.html"
        onReload={onReload}
      />,
    );
    const body = screen.getByRole("group", { name: `Not updating since ${clockTime(SINCE)}.` });
    expect(body.getAttribute("data-tile-problem")).toBe("view-stale");
    expect(screen.getByRole("img", { name: "Not updating" }).dataset.mark).toBe("ready");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Reload",
      "Open source file",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open source file" }));
    expect(spies.editor).toHaveBeenCalledWith("/c/team/board.html");
    expect(onReload).not.toHaveBeenCalled();
  });
});

describe("useViewProblem", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("holds a load problem until the doc loads again, and ignores script and bridge problems", () => {
    const { result } = renderHook(() => useViewProblem(true));
    act(() => result.current.onDocProblem({ kind: "script", message: "boom" }));
    expect(result.current.problem).toBeNull();
    act(() => result.current.onDocProblem({ kind: "load", message: "frame crashed" }));
    expect(result.current.problem).toEqual({ kind: "failed", message: "frame crashed" });
    act(() => result.current.onDocLoaded());
    expect(result.current.problem).toBeNull();
  });

  it("shows a stale view with its since time once it stays stale on screen past the grace", () => {
    const { result } = renderHook(() => useViewProblem(true));
    act(() => result.current.onDocStale(SINCE));
    expect(result.current.problem).toBeNull();
    act(() => vi.advanceTimersByTime(STALE_GRACE_MS));
    expect(result.current.problem).toEqual({ kind: "stale", sinceMs: SINCE });
    act(() => result.current.onDocStale(null));
    expect(result.current.problem).toBeNull();
  });

  it("shows nothing for a stale view that catches up within the grace, or is hidden", () => {
    const { result, rerender } = renderHook(({ visible }) => useViewProblem(visible), {
      initialProps: { visible: false },
    });
    act(() => result.current.onDocStale(SINCE));
    act(() => vi.advanceTimersByTime(STALE_GRACE_MS * 3));
    expect(result.current.problem).toBeNull();
    rerender({ visible: true });
    act(() => vi.advanceTimersByTime(STALE_GRACE_MS - 1));
    act(() => result.current.onDocStale(null));
    act(() => vi.advanceTimersByTime(STALE_GRACE_MS));
    expect(result.current.problem).toBeNull();
  });

  it("lets a failure win over a stale view", () => {
    const { result } = renderHook(() => useViewProblem(true));
    act(() => result.current.onDocStale(SINCE));
    act(() => vi.advanceTimersByTime(STALE_GRACE_MS));
    act(() => result.current.onDocProblem({ kind: "load", message: "HTTP 500" }));
    expect(result.current.problem).toEqual({ kind: "failed", message: "HTTP 500" });
  });

  it("Reload clears the problem and bumps the frame's attempt, so the frame remounts", () => {
    const { result } = renderHook(() => useViewProblem(true));
    act(() => result.current.onDocProblem({ kind: "load", message: "HTTP 500" }));
    const before = result.current.attempt;
    act(() => result.current.reload());
    expect(result.current.problem).toBeNull();
    expect(result.current.attempt).toBe(before + 1);
  });

  it("keeps its handlers stable across renders (the viewer keeps them in refs)", () => {
    const { result, rerender } = renderHook(() => useViewProblem(true));
    const first = result.current;
    rerender();
    expect(result.current.onDocProblem).toBe(first.onDocProblem);
    expect(result.current.onDocLoaded).toBe(first.onDocLoaded);
    expect(result.current.onDocStale).toBe(first.onDocStale);
  });
});
