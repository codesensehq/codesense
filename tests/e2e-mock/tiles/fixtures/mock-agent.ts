// SPDX-License-Identifier: MIT
import type { Page } from "@playwright/test";

type AgentsWindow = Window & { __mockAgents: { addSession(row: unknown): void } };

/**
 * Starts one live session of the saved agent at `agentRevision` (`org/team/name@rev`) in the mock
 * backend, as a launch would: a running row in the launch registry, announced like a real bind.
 * It adds a session row only, no tile. Read the count before and after it.
 */
export const startMockAgent = (
  page: Page,
  opts: { agentRevision: string; handle: string; sessionId?: string },
) =>
  page.evaluate(
    ({ agentRevision, handle, sessionId }) =>
      (window as unknown as AgentsWindow).__mockAgents.addSession({
        handle,
        sessionId,
        kind: "dashboard-launched",
        alive: true,
        status: "running",
        backgrounded: false,
        startedWith: null,
        startedAtMs: Date.now() - 60_000,
        launcher: "virtual://agents",
        agentRevision,
        lastOutputMs: null,
      }),
    { ...opts, sessionId: opts.sessionId ?? opts.handle },
  );
