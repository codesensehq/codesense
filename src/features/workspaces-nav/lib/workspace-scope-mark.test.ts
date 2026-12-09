// SPDX-License-Identifier: MIT
/**
 * A workspace row's mark is the shared scope roll-up (`selectScopeMarkFacts`) over its agents: the
 * most urgent member's mark by the one urgency order, and how many members show each mark, from
 * which a row reads how many need you. The same selector the pills, tabs and status nav read.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { selectScopeMarkFacts } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentStatus } from "@/shared/lib/agent-status-config";
import { projectSessionStatus, resetSessionProjection } from "@/test/session-projection-fixture";

type Agent = Parameters<typeof selectScopeMarkFacts>[2];
const NO_AGENT = { bySession: {}, exitBySession: {}, stateSince: {} } as unknown as Agent;

beforeEach(() => resetSessionProjection());

/** The workspace's facts over sessions with these projected statuses. */
function workspaceFacts(statuses: Record<string, AgentStatus>) {
  for (const [id, status] of Object.entries(statuses)) projectSessionStatus(id, status);
  return selectScopeMarkFacts(
    { aiStatusBySession: {} } as Parameters<typeof selectScopeMarkFacts>[0],
    {},
    NO_AGENT,
    Object.keys(statuses).map((sessionId) => ({ sessionId })),
  );
}

describe("a workspace's mark over its agents", () => {
  it("shows the most urgent: needs you over an error over work over idle", () => {
    expect(workspaceFacts({ a: "idle", b: "thinking", c: "errored", d: "paused" }).mark).toBe(
      "permission",
    );
    expect(workspaceFacts({ a: "idle", b: "thinking", c: "errored" }).mark).toBe("error");
    expect(workspaceFacts({ a: "idle", b: "thinking" }).mark).toBe("thinking");
    expect(workspaceFacts({ a: "idle", b: "idle" }).mark).toBe("ready");
  });

  it("counts the members by mark, so a row can say how many need you", () => {
    const { counts } = workspaceFacts({
      a: "awaiting-answer",
      b: "paused",
      c: "thinking",
      d: "idle",
      e: "blocked",
    });
    expect(counts).toEqual({ question: 1, permission: 1, blocked: 1, thinking: 1, ready: 1 });
    const needsYou = (counts.question ?? 0) + (counts.permission ?? 0) + (counts.blocked ?? 0);
    expect(needsYou).toBe(3);
  });

  it("has no mark over no agents", () => {
    expect(workspaceFacts({}).mark).toBeUndefined();
    expect(useAgentListProjectionStore.getState().sessions ?? []).toEqual([]);
  });
});
