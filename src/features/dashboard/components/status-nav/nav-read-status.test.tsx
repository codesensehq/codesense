// SPDX-License-Identifier: MIT
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavReadStatus } from "./nav-read-status";
import { parseScanFailure } from "@/shared/lib/pipeline-graph/parse-scan-failure";
import type { NavReadState, ReadStateKind } from "@/shared/lib/pipeline-graph/read-state";
import type { ScanProgress } from "@/shared/lib/pipeline-graph/types";

const progress = (over: Partial<ScanProgress> = {}): ScanProgress => ({
  filesSeen: 104_318,
  filesPending: 43_114,
  dirsPending: 0,
  stopped: false,
  ...over,
});

const retry = vi.fn();
const state = (kind: ReadStateKind, over: Partial<NavReadState> = {}): NavReadState => ({
  kind,
  reading: kind === "cold" || kind === "partial" || kind === "refreshing",
  stalled: false,
  failure: null,
  source: "team",
  retry,
  ...over,
});

let reducedMotion = false;
beforeEach(() => {
  vi.useFakeTimers();
  retry.mockReset();
  reducedMotion = false;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("reduce") && reducedMotion,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const view = (s: NavReadState | null) => (
  <NavReadStatus state={s} rootPath="/ctx/acme" teamName="acme" />
);
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const line = () => screen.queryByTestId("nav-read-status");

describe("NavReadStatus", () => {
  it("cold: nothing for 299 ms, then the line, the live count and hidden skeleton rows", () => {
    render(view(state("cold", { progress: progress({ filesSeen: 18_240 }) })));
    advance(299);
    expect(line()).toBeNull();
    advance(1);
    expect(screen.getByRole("status")).toHaveTextContent("Reading team context…");
    expect(screen.getByText("18,240 files")).toHaveAttribute("aria-hidden");
    expect(screen.getByTestId("nav-read-skeleton")).toHaveAttribute("aria-hidden", "true");
  });

  it("partial: parsed / found with a hidden count, the bar only once every folder is listed", () => {
    const { rerender } = render(view(state("partial", { progress: progress() })));
    expect(screen.getByRole("status")).toHaveTextContent("Filling in details");
    expect(screen.getByText("61,204 / 104,318")).toHaveAttribute("aria-hidden");
    expect(screen.getByTestId("nav-read-bar")).toBeInTheDocument();
    rerender(view(state("partial", { progress: progress({ dirsPending: 4 }) })));
    expect(screen.queryByTestId("nav-read-bar")).toBeNull();
  });

  it("slow: switches at 10,000 ms of partial, not 9,999", () => {
    render(view(state("partial", { progress: progress() })));
    advance(9_999);
    expect(screen.getByRole("status")).toHaveTextContent("Filling in details");
    advance(1);
    expect(screen.getByRole("status")).toHaveTextContent("Still filling in");
    expect(line()).toHaveTextContent("Large context. Filter covers what's read so far.");
  });

  it("a read continued after a stop starts its slow clock again", () => {
    const { rerender } = render(view(state("partial", { progress: progress() })));
    advance(10_000);
    expect(screen.getByRole("status")).toHaveTextContent("Still filling in");
    rerender(view(state("stopped", { progress: progress({ stopped: true }) })));
    rerender(view(state("partial", { progress: progress() })));
    expect(screen.getByRole("status")).toHaveTextContent("Filling in details");
    advance(9_999);
    expect(screen.getByRole("status")).toHaveTextContent("Filling in details");
    advance(1);
    expect(screen.getByRole("status")).toHaveTextContent("Still filling in");
  });

  it("stopped: a warning with Continue reading, which retries", () => {
    render(view(state("stopped", { stalled: true, progress: progress() })));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Stopped at 61,204 of 104,318 files");
    expect(alert).toHaveTextContent("No progress for 15 s. The list is incomplete.");
    expect(alert).toHaveAttribute("data-severity", "warning");
    fireEvent.click(screen.getByRole("button", { name: "Continue reading" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("failedEmpty: the block with its cause, Retry, Copy details with the raw text, and the hint", () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const raw = "Failed to read directory: /ctx/acme: No such file or directory (os error 2)";
    render(view(state("failedEmpty", { failure: parseScanFailure(raw, null) })));
    const block = screen.getByRole("alert");
    expect(block).toHaveTextContent("Couldn't read team context");
    expect(block).toHaveTextContent(
      "The folder /ctx/acme isn't there. It may have been moved or renamed.",
    );
    expect(block).toHaveTextContent("Retry looks for the folder again.");
    expect(block).not.toHaveTextContent("os error");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(raw));
  });

  it("failedPartway: a danger line over the rows with Retry", () => {
    const failure = parseScanFailure(
      "Failed to read directory: /ctx/acme/reviews: Permission denied (os error 13)",
      null,
    );
    render(view(state("failedPartway", { failure })));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-severity", "error");
    expect(alert).toHaveTextContent("Couldn't read /ctx/acme/reviews");
    expect(alert).toHaveTextContent("Permission denied. Everything else is shown.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("refreshFailed keeps the list under a warning with Retry", () => {
    render(view(state("refreshFailed")));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't check for changes.");
  });

  it("refreshing: nothing for 999 ms, then a quiet status line", () => {
    render(view(state("refreshing")));
    advance(999);
    expect(line()).toBeNull();
    advance(1);
    expect(screen.getByRole("status")).toHaveTextContent("Checking for changes…");
  });

  it("empty is the list's own block, so the line is silent", () => {
    render(view(state("empty")));
    expect(line()).toBeNull();
  });

  it("shows one line at a time, and announces on a state change only", () => {
    const { rerender } = render(view(state("partial", { progress: progress() })));
    const first = screen.getByRole("status");
    rerender(view(state("partial", { progress: progress({ filesPending: 10 }) })));
    // The same node: only the hidden count changed, so nothing new is announced.
    expect(screen.getByRole("status")).toBe(first);
    expect(screen.getAllByTestId("nav-read-status")).toHaveLength(1);
    rerender(view(state("stopped", { stalled: true, progress: progress() })));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("only the reading line spins, and its spin and the skeleton pulse are motion-safe", () => {
    render(view(state("cold")));
    advance(300);
    const spinner = line()!.querySelector("svg")!;
    expect(spinner.getAttribute("class")).toContain("motion-safe:animate-spin");
    for (const pulse of line()!.querySelectorAll('[data-slot="skeleton"]')) {
      expect(pulse.className).toContain("motion-reduce:animate-none");
    }
  });

  it("fades out over 150 ms when the state clears", () => {
    const { rerender } = render(view(state("partial", { progress: progress() })));
    rerender(view(null));
    expect(line()).toHaveClass("opacity-0");
    advance(149);
    expect(line()).not.toBeNull();
    advance(1);
    expect(line()).toBeNull();
  });

  it("drops the line at once under reduced motion", () => {
    reducedMotion = true;
    const { rerender } = render(view(state("partial", { progress: progress() })));
    rerender(view(null));
    expect(line()).toBeNull();
  });
});
