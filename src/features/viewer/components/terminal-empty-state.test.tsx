// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { TerminalEmptyState } from "./terminal-empty-state";

describe("TerminalEmptyState — SW-EW-18 AC-8", () => {
  it("renders the empty state (no spawnable bare terminal)", () => {
    render(<TerminalEmptyState onOpenWorkspace={vi.fn()} />);
    expect(screen.getByTestId("terminal-empty-state")).toBeInTheDocument();
    expect(screen.getByText(/No workspace open/i)).toBeInTheDocument();
  });

  it("the affordance opens a workspace (not a terminal)", () => {
    const onOpenWorkspace = vi.fn();
    render(<TerminalEmptyState onOpenWorkspace={onOpenWorkspace} />);
    fireEvent.click(screen.getByTestId("terminal-empty-state-open"));
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1);
  });

  it("the CTA reads 'Open workspace' (SW-EW-30 relabel)", () => {
    render(<TerminalEmptyState onOpenWorkspace={vi.fn()} />);
    expect(screen.getByTestId("terminal-empty-state-open")).toHaveTextContent("Open workspace");
  });

  it("with no action, its copy names none: the heading alone, and neither action", () => {
    for (const backgroundCount of [0, 2]) {
      const { unmount } = render(<TerminalEmptyState backgroundCount={backgroundCount} />);
      const state = screen.getByTestId("terminal-empty-state");
      expect(state).toHaveTextContent("No workspace open");
      expect(state.textContent).not.toMatch(/open a story|open one|start an agent|start another/i);
      expect(screen.queryByTestId("terminal-empty-state-open")).toBeNull();
      expect(screen.queryByTestId("terminal-empty-state-start-agent")).toBeNull();
      unmount();
    }
  });
});

describe("TerminalEmptyState — background-aware copy (SW-EW-30)", () => {
  it("with no background workspaces, nudges opening the first one", () => {
    render(<TerminalEmptyState onOpenWorkspace={vi.fn()} backgroundCount={0} />);
    expect(
      screen.getByText(/Open a story's workspace to start a terminal here/i),
    ).toBeInTheDocument();
    // SW-LN-B37: plain copy, no CLI jargon.
    expect(screen.queryByText(/epic-integration|The CLI runs/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/running in the background/i)).not.toBeInTheDocument();
  });

  it("acknowledges background workspaces (plural) when present", () => {
    render(<TerminalEmptyState onOpenWorkspace={vi.fn()} backgroundCount={3} />);
    expect(screen.getByText(/3 workspaces still running in the background/i)).toBeInTheDocument();
  });

  it("uses the singular form for exactly one background workspace", () => {
    render(<TerminalEmptyState onOpenWorkspace={vi.fn()} backgroundCount={1} />);
    expect(screen.getByText(/1 workspace still running in the background/i)).toBeInTheDocument();
    // not the plural "workspaces"
    expect(screen.queryByText(/1 workspaces /i)).not.toBeInTheDocument();
  });

  it("still offers 'Open workspace' even with background workspaces present", () => {
    const onOpenWorkspace = vi.fn();
    render(<TerminalEmptyState onOpenWorkspace={onOpenWorkspace} backgroundCount={2} />);
    fireEvent.click(screen.getByTestId("terminal-empty-state-open"));
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1);
  });
});

describe("TerminalEmptyState — Start an agent (G6)", () => {
  it("offers Start an agent first, beside Open workspace, and runs it", () => {
    const onStartAgent = vi.fn();
    render(<TerminalEmptyState onOpenWorkspace={vi.fn()} onStartAgent={onStartAgent} />);
    const start = screen.getByTestId("terminal-empty-state-start-agent");
    expect(start).toHaveTextContent("Start an agent");
    expect(screen.getByTestId("terminal-empty-state-open")).toBeInTheDocument();
    expect(
      screen.getByText(/Start an agent here, or open a story's workspace/i),
    ).toBeInTheDocument();
    fireEvent.click(start);
    expect(onStartAgent).toHaveBeenCalledTimes(1);
  });

  it("without a way to start one, offers only Open workspace", () => {
    render(<TerminalEmptyState onOpenWorkspace={vi.fn()} />);
    expect(screen.queryByTestId("terminal-empty-state-start-agent")).toBeNull();
  });
});
