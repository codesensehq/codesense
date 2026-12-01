// SPDX-License-Identifier: MIT
/**
 * The tiles flag decides the tile problem bodies: off, today's states show and none of the new
 * bodies mount; on, they return.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));
vi.mock("../lib/agent-tile-problem", () => ({
  useAgentTileProblem: () => ({
    problem: { kind: "crashed" },
    sessionId: "tab-1",
    agent: "dev",
    machine: null,
    machineId: null,
  }),
}));
vi.mock("./agent-tile-body", () => ({
  AgentTileBody: () => <div data-testid="today-agent-body" />,
}));
vi.mock("./agent-failed-body", () => ({
  AgentFailedTile: () => <div data-tile-problem="agent-failed" />,
}));
vi.mock("../stores/worktree-roster-store", () => ({
  useWorktreeRosterStore: (pick: (s: unknown) => unknown) => pick({ rows: [], error: null }),
}));
vi.mock("../lib/diff-gone", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useMergedPr: () => null,
}));
vi.mock("./tile-tab-faces", () => ({ useDiffWorktrees: () => [], diffKeyOfRow: () => "" }));

import { resetTileProblemsFlagForTests } from "../lib/tile-problems-flag";
import { AgentProblemGate } from "./agent-problem-gate";
import { DiffMissingBody } from "./diff-gone-body";
import { ViewProblemLayer } from "./view-failed-body";

const context = { visible: true, reportLoading: vi.fn() };
const place = { orgRoot: "/o", team: { org: "acme", team: "delivery" } };

async function mount(on: boolean) {
  flag.on = on;
  resetTileProblemsFlagForTests();
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <>
        <AgentProblemGate tileKey="agent:acme:delivery/dev" context={context} place={place} />
        <DiffMissingBody
          tileKey="diff:source:gone-tree"
          place={place}
          fallback={<div data-testid="today-diff-note" />}
        />
        <ViewProblemLayer
          problem={{ kind: "failed", message: "frame crashed" }}
          filePath="/c/board.html"
          onReload={vi.fn()}
        >
          <div data-testid="today-frame" />
        </ViewProblemLayer>
      </>,
    );
  });
  return view;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => resetTileProblemsFlagForTests());

describe("the tile problem bodies and the tiles flag", () => {
  it("flag off: today's bodies show and no problem body mounts", async () => {
    const { container } = await mount(false);
    expect(screen.getByTestId("today-agent-body")).toBeTruthy();
    expect(screen.getByTestId("today-frame")).toBeTruthy();
    expect(screen.getByTestId("today-diff-note")).toBeTruthy();
    expect(container.querySelector("[data-tile-problem]")).toBeNull();
  });

  it("flag on: the problem bodies return, and the view keeps its frame mounted under its body", async () => {
    const { container } = await mount(true);
    expect(screen.queryByTestId("today-agent-body")).toBeNull();
    expect(container.querySelector('[data-tile-problem="agent-failed"]')).toBeTruthy();
    expect(container.querySelector('[data-tile-problem="view-failed"]')).toBeTruthy();
    expect(container.querySelector('[data-tile-problem="diff-gone"]')).toBeTruthy();
    expect(screen.queryByTestId("today-diff-note")).toBeNull();
    expect(screen.getByTestId("today-frame")).toBeTruthy();
  });

  it("flag off then on: the bodies come back with the flag", async () => {
    const off = await mount(false);
    expect(off.container.querySelector("[data-tile-problem]")).toBeNull();
    off.unmount();
    const on = await mount(true);
    expect(on.container.querySelector("[data-tile-problem]")).toBeTruthy();
  });
});
