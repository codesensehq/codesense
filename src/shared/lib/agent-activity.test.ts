// SPDX-License-Identifier: MIT
/**
 * The one agent-activity mapping: each state's icon, colour token and label, the status each
 * session reads as, and the one aggregate rule a workspace's row uses.
 */
import { describe, expect, it } from "vitest";

import {
  AGENT_ACTIVITY,
  AGENT_ACTIVITY_ORDER,
  agentActivity,
  isQuietActivity,
  workspaceActivity,
  type AgentActivityState,
} from "./agent-activity";
import { AGENT_STATUSES, type AgentStatus } from "./agent-status-config";

describe("AGENT_ACTIVITY", () => {
  it.each<[AgentActivityState, string, string, string]>([
    ["needs", "question", "var(--cs-status-needs)", "Needs you"],
    ["errored", "error", "var(--cs-status-failed)", "Error"],
    ["running", "thinking", "var(--cs-status-busy)", "Working"],
    ["idle", "ready", "var(--cs-status-idle)", "Ready"],
    ["unknown", "unknown", "var(--cs-status-idle)", "Not seen yet"],
    ["exited", "ended", "var(--cs-status-idle)", "Ended"],
    ["offline", "offline", "var(--cs-status-idle)", "Machine offline"],
  ])("%s draws %s in %s, named %s", (state, icon, tone, label) => {
    expect(AGENT_ACTIVITY[state]).toEqual({ icon, tone, label });
  });

  it("names every state once in the urgency order", () => {
    expect([...AGENT_ACTIVITY_ORDER].sort()).toEqual(Object.keys(AGENT_ACTIVITY).sort());
  });

  it("gives each state its own icon, so no two states look alike", () => {
    const icons = Object.values(AGENT_ACTIVITY).map((look) => look.icon);
    expect(new Set(icons).size).toBe(icons.length);
  });
});

describe("agentActivity", () => {
  it.each<[AgentStatus, AgentActivityState]>([
    ["awaiting-answer", "needs"],
    ["paused", "needs"],
    ["blocked", "needs"],
    ["dropped", "needs"],
    ["failed", "errored"],
    ["crashed", "errored"],
    ["errored", "errored"],
    ["running", "running"],
    ["thinking", "running"],
    ["tool-running", "running"],
    ["idle", "idle"],
    ["stalled", "idle"],
    ["unknown", "unknown"],
    ["completed", "exited"],
    ["done", "exited"],
  ])("status %s reads as %s", (status, state) => {
    expect(agentActivity(status)).toBe(state);
  });

  it("covers every status", () => {
    for (const status of AGENT_STATUSES)
      expect(AGENT_ACTIVITY_ORDER).toContain(agentActivity(status));
  });

  it("reads needs when the host's needs-you set holds the session", () => {
    expect(agentActivity("idle", { waiting: true })).toBe("needs");
    expect(agentActivity("running", { waiting: true })).toBe("needs");
  });

  it("reads offline on an offline machine, except a known end", () => {
    expect(agentActivity("running", { offline: true })).toBe("offline");
    expect(agentActivity("awaiting-answer", { offline: true, waiting: true })).toBe("offline");
    expect(agentActivity("done", { offline: true })).toBe("exited");
    expect(agentActivity("crashed", { offline: true })).toBe("errored");
  });
});

describe("workspaceActivity", () => {
  it("is undefined with no agents", () => {
    expect(workspaceActivity([])).toBeUndefined();
    expect(workspaceActivity([undefined])).toBeUndefined();
  });

  it.each<[AgentActivityState[], AgentActivityState]>([
    [["idle", "running", "needs"], "needs"],
    [["running", "errored"], "errored"],
    [["needs", "errored"], "needs"],
    [["idle", "running"], "running"],
    [["exited", "idle"], "idle"],
    [["unknown", "exited"], "unknown"],
    [["offline", "exited"], "exited"],
  ])("%j rolls up to %s", (states, top) => {
    expect(workspaceActivity(states)).toBe(top);
  });

  it("picks by AGENT_ACTIVITY_ORDER, whatever order the agents come in", () => {
    const all = [...AGENT_ACTIVITY_ORDER];
    expect(workspaceActivity(all.reverse())).toBe(AGENT_ACTIVITY_ORDER[0]);
  });

  it("calls only needs, errored and running loud enough for a workspace row", () => {
    expect(AGENT_ACTIVITY_ORDER.filter((s) => !isQuietActivity(s))).toEqual([
      "needs",
      "errored",
      "running",
    ]);
    expect(isQuietActivity(undefined)).toBe(true);
  });
});
