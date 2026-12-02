// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clockTime } from "@/features/machines/lib/machine-file-path";

const spies = vi.hoisted(() => ({
  close: vi.fn(),
  stop: vi.fn(),
  relaunch: vi.fn(),
  launch: vi.fn(),
  view: vi.fn(),
  ask: vi.fn(),
}));
vi.mock("../lib/tile-key-actions", () => ({ closeKeyInTiles: spies.close }));
vi.mock("../lib/agent-stop-action", () => ({ stopAgent: spies.stop }));
vi.mock("@/shared/lib/agent-session-launcher", () => ({
  relaunchAgentInLiveShell: spies.relaunch,
}));
vi.mock("@/features/agents/lib/launch-sheet", () => ({ openLaunchSheet: spies.launch }));
vi.mock("../stores/agent-tile-view", () => ({ chooseAgentTileView: spies.view }));
vi.mock("../lib/agent-crash-facts", () => ({
  useAgentCrashFacts: () => ({
    agent: "dev",
    reason: "Exited with code 1: out of memory in pnpm test",
    lead: { handle: "story-lead", name: "story-lead", toldAtMs: null },
    lastLines: ["$ pnpm test", "FATAL ERROR: heap out of memory"],
    restart: spies.relaunch,
    ask: spies.ask,
  }),
}));

import { AgentFailedBody, AgentFailedTile } from "./agent-failed-body";

const AT = Date.UTC(2026, 11, 1, 14, 2);

const props = (over = {}) => ({
  agent: "dev",
  reason: "Exited with code 1: out of memory in pnpm test",
  lead: { name: "story-lead", toldAtMs: AT } as { name: string; toldAtMs: number | null } | null,
  lastLines: ["$ pnpm test", "FATAL ERROR: heap out of memory"] as string[] | null,
  onAsk: vi.fn(),
  onRestart: vi.fn(),
  onOpenCli: vi.fn(),
  onClose: vi.fn(),
  ...over,
});

const buttonNames = () => screen.getAllByRole("button").map((b) => b.textContent);

beforeEach(() => vi.clearAllMocks());

describe("AgentFailedBody", () => {
  it("shows the doing-now line, its last lines, the reason and who was told", () => {
    render(<AgentFailedBody {...props()} />);
    const body = screen.getByRole("group", { name: "dev exited with an error" });
    expect(body.getAttribute("data-tile-problem")).toBe("agent-failed");
    expect(screen.getByTestId("tile-problem-headline").textContent).toBe(
      "dev exited with an error",
    );
    expect(screen.getByTestId("agent-failed-last-lines").textContent).toBe(
      "$ pnpm test\nFATAL ERROR: heap out of memory",
    );
    expect(screen.getByTestId("agent-failed-reason").textContent).toBe(
      "Exited with code 1: out of memory in pnpm test",
    );
    expect(screen.getByTestId("agent-failed-told").textContent).toBe(
      `story-lead was told at ${clockTime(AT)}.`,
    );
    expect(screen.getByRole("img", { name: "Crashed" })).toBeTruthy();
  });

  it("makes Ask the primary, then Restart, Open CLI and Close tile", () => {
    render(<AgentFailedBody {...props()} />);
    expect(buttonNames()).toEqual(["Ask story-lead", "Restart", "Open CLI", "Close tile"]);
    expect(screen.getByRole("button", { name: "Ask story-lead" }).dataset.primary).toBe("true");
    expect(screen.getByRole("button", { name: "Restart" }).dataset.primary).toBeUndefined();
  });

  it("omits the told line and Ask with no launching lead, and makes Restart primary", () => {
    render(<AgentFailedBody {...props({ lead: null })} />);
    expect(screen.queryByTestId("agent-failed-told")).toBeNull();
    expect(buttonNames()).toEqual(["Restart", "Open CLI", "Close tile"]);
    expect(screen.getByRole("button", { name: "Restart" }).dataset.primary).toBe("true");
  });

  it("keeps Ask but no told line while the notice's time is unknown", () => {
    render(<AgentFailedBody {...props({ lead: { name: "story-lead", toldAtMs: null } })} />);
    expect(screen.queryByTestId("agent-failed-told")).toBeNull();
    expect(buttonNames()[0]).toBe("Ask story-lead");
  });

  it("draws no last-lines block when there are none", () => {
    render(<AgentFailedBody {...props({ lastLines: [] })} />);
    expect(screen.queryByTestId("agent-failed-last-lines")).toBeNull();
  });

  it("runs each action's own handler", () => {
    const p = props();
    render(<AgentFailedBody {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask story-lead" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    fireEvent.click(screen.getByRole("button", { name: "Open CLI" }));
    expect(p.onAsk).toHaveBeenCalledTimes(1);
    expect(p.onRestart).toHaveBeenCalledTimes(1);
    expect(p.onOpenCli).toHaveBeenCalledTimes(1);
    expect(p.onClose).not.toHaveBeenCalled();
  });
});

describe("AgentFailedTile", () => {
  const tile = () =>
    render(
      <AgentFailedTile
        tileKey="agent:acme:delivery/dev"
        teamKey="acme:delivery"
        sessionId="tab-1"
      />,
    );

  it("closes this tile only: Close tile stops, ends and launches nothing", () => {
    tile();
    fireEvent.click(screen.getByRole("button", { name: "Close tile" }));
    expect(spies.close).toHaveBeenCalledWith("acme:delivery", "agent:acme:delivery/dev");
    expect(spies.stop).not.toHaveBeenCalled();
    expect(spies.relaunch).not.toHaveBeenCalled();
    expect(spies.launch).not.toHaveBeenCalled();
    expect(spies.ask).not.toHaveBeenCalled();
  });

  it("Open CLI flips this tile to its CLI", () => {
    tile();
    fireEvent.click(screen.getByRole("button", { name: "Open CLI" }));
    expect(spies.view).toHaveBeenCalledWith("agent:acme:delivery/dev", "tab-1", "cli", "focus");
  });

  it("Ask and Restart go through the crash facts' own actions", () => {
    tile();
    fireEvent.click(screen.getByRole("button", { name: "Ask story-lead" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(spies.ask).toHaveBeenCalledTimes(1);
    expect(spies.relaunch).toHaveBeenCalledTimes(1);
    expect(spies.close).not.toHaveBeenCalled();
  });
});
