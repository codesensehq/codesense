// SPDX-License-Identifier: MIT
import { render, screen, within } from "@/test-utils";
import { describe, expect, it, vi } from "vitest";

import type { RunOutcomeRead } from "@/shared/lib/run-outcome";

vi.mock("@/features/viewer/components/agent-result-panel", () => ({ openAgentResult: vi.fn() }));

import { RunsView } from "./runs-view";

const run = (id: string, ended: string, started: string): RunOutcomeRead =>
  ({
    outcome: {
      story_id: `s-${id}`,
      run_id: id,
      status: "success",
      started_at: started,
      ended_at: ended,
    },
    validated: "completed",
  }) as RunOutcomeRead;

const runs = [
  run("a", "2026-12-04T10:30:00", "2026-12-04T10:00:00"),
  run("b", "2026-12-04T09:30:00", "2026-12-04T09:00:00"),
  run("c", "2026-12-03T09:30:00", "2026-12-03T09:00:00"),
];

describe("RunsView by day", () => {
  it("groups the runs under a day heading with its count, and shows a dash where agent and cost are unknown", () => {
    render(<RunsView teamKey="o/t" runs={runs} byDay />);
    const days = screen.getAllByTestId("run-day").map((el) => el.textContent);
    expect(days).toHaveLength(2);
    expect(days[0]).toMatch(/· 2$/);
    expect(days[1]).toMatch(/· 1$/);
    const row = screen.getAllByRole("listitem").find((li) => li.textContent?.includes("s-a"))!;
    expect(within(row).getByText(/agent — · cost —/)).toBeInTheDocument();
  });

  it("draws no day heading without the prop", () => {
    render(<RunsView teamKey="o/t" runs={runs} />);
    expect(screen.queryAllByTestId("run-day")).toHaveLength(0);
  });
});
