// SPDX-License-Identifier: MIT
/**
 * An agent tile coming back that crashes or goes offline instead: the gate swaps its body for the
 * problem body, and the host's loading form goes with the body, so Restart and Open CLI are never
 * left under the skeleton.
 */
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TileHost, type TileBodyContext } from "@/shared/tiling/tile-host";
import { row } from "@/shared/tiling/tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("../lib/agent-tile-problem", async () => {
  const { create } = await import("zustand");
  const facts = create<{ problem: null | { kind: string; machine?: string } }>(() => ({
    problem: null,
  }));
  return {
    facts,
    useAgentTileProblem: () => ({
      problem: facts((s) => s.problem),
      sessionId: "tab-1",
      agent: "dev",
      machine: null,
      machineId: null,
    }),
  };
});
// The body as it is while its agent reconnects: loading, through the real report.
vi.mock("./agent-tile-body", async () => {
  const { useResumeLoading } = await import("../lib/agent-resume");
  return {
    AgentTileBody: ({ context }: { context: TileBodyContext }) => {
      useResumeLoading(context, "reconnecting");
      return <div data-testid="agent-body" />;
    },
  };
});
vi.mock("./agent-failed-body", () => ({
  AgentFailedTile: () => <button type="button">Restart</button>,
}));
vi.mock("./agent-offline-body", () => ({
  AgentOfflineTile: () => <button type="button">Retry</button>,
}));

import * as problems from "../lib/agent-tile-problem";
import { resetTileProblemsFlagForTests } from "../lib/tile-problems-flag";
import { AgentProblemGate } from "./agent-problem-gate";

const KEY = "agent:acme:delivery/dev";
const place = { orgRoot: "/o", team: { org: "acme", team: "delivery" } };

const { facts } = problems as unknown as {
  facts: { setState(s: { problem: null | { kind: string; machine?: string } }): void };
};
const wrapper = () => document.querySelector<HTMLElement>(`[data-tile-body="${KEY}"]`)!;

async function mount() {
  await act(async () => {
    render(
      <TileHost
        node={row(KEY)}
        renderBody={(key, context) => (
          <AgentProblemGate tileKey={key} context={context} place={place} />
        )}
        onSizesCommit={() => {}}
      />,
    );
  });
}

beforeEach(() => {
  facts.setState({ problem: null });
  resetTileProblemsFlagForTests();
});

describe("an agent tile coming back that hits a problem", () => {
  for (const [name, problem, action] of [
    ["crashed", { kind: "crashed" }, "Restart"],
    ["offline", { kind: "offline", machine: "infra-box" }, "Retry"],
  ] as const) {
    it(`reconnecting → ${name}: its problem body shows with no loading form over it`, async () => {
      await mount();
      expect(screen.getByTestId("agent-body")).toBeInTheDocument();
      expect(wrapper().querySelector("[data-tile-loading]")).toBeTruthy();

      act(() => facts.setState({ problem }));
      expect(screen.queryByTestId("agent-body")).toBeNull();
      expect(screen.getByRole("button", { name: action })).toBeVisible();
      expect(wrapper().querySelector("[data-tile-loading]")).toBeNull();
    });
  }
});
