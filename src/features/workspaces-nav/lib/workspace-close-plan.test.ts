// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { AgentStatus } from "@/shared/lib/agent-status-config";

import { planWorkspaceClose, type PlannedAgent } from "./workspace-close-plan";

// app ─ page ─ section, and app ─ feature; scratch stands alone.
const parents = { page: "app", section: "page", feature: "app" };
const agent = (handle: string, status: AgentStatus): PlannedAgent => ({
  handle,
  name: handle,
  status,
});
const AGENTS: Record<string, PlannedAgent[]> = {
  app: [agent("lead", "idle")],
  page: [agent("dev", "thinking")],
  section: [agent("shell-1", "idle"), agent("tester", "tool-running")],
  feature: [],
  scratch: [agent("solo", "idle")],
};
const agentsOf = (id: string) => AGENTS[id] ?? [];
const ALL_OPEN = new Set(["app", "page", "section", "feature", "scratch"]);

describe("planWorkspaceClose", () => {
  it("closes a leaf with idle agents without asking", () => {
    const plan = planWorkspaceClose("scratch", parents, ALL_OPEN, agentsOf);
    expect(plan.order.map((w) => w.id)).toEqual(["scratch"]);
    expect(plan).toMatchObject({ agentCount: 1, busyCount: 0, confirm: false });
  });

  it("asks before a leaf whose agent is working, and marks it busy", () => {
    const plan = planWorkspaceClose("section", parents, ALL_OPEN, agentsOf);
    expect(plan.confirm).toBe(true);
    expect(plan.busyCount).toBe(1);
    expect(plan.order[0].agents).toEqual([
      { handle: "shell-1", name: "shell-1", busy: false },
      { handle: "tester", name: "tester", busy: true },
    ]);
  });

  it("closes a parent's open subtree deepest first, then the parent, always asking", () => {
    const plan = planWorkspaceClose("app", parents, ALL_OPEN, agentsOf);
    const order = plan.order.map((w) => w.id);
    expect(order.at(-1)).toBe("app");
    expect(order.indexOf("section")).toBeLessThan(order.indexOf("page"));
    expect(new Set(order)).toEqual(new Set(["section", "page", "feature", "app"]));
    expect(plan).toMatchObject({ agentCount: 4, busyCount: 2, confirm: true });
  });

  it("asks for a subtree even when every agent in it is idle", () => {
    const plan = planWorkspaceClose("app", parents, ALL_OPEN, (id) =>
      agentsOf(id).map((a) => ({ ...a, status: "idle" })),
    );
    expect(plan.busyCount).toBe(0);
    expect(plan.confirm).toBe(true);
  });

  it("leaves out workspaces that are already closed", () => {
    const plan = planWorkspaceClose("app", parents, new Set(["app", "section"]), agentsOf);
    expect(plan.order.map((w) => w.id)).toEqual(["section", "app"]);
    expect(planWorkspaceClose("page", parents, new Set(), agentsOf).order).toEqual([]);
  });
});
