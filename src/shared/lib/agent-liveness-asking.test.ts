// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from "vitest";

import { verifyAgentLive } from "@/shared/lib/agent-liveness";
import type { AgentMessagePayload } from "@/shared/lib/agent-handshake";

const h = vi.hoisted(() => ({
  // The host refuses an agent's write while the session asks; a person's would be typed.
  writePty: vi.fn(async (_sessionId: string, _data: string, origin?: string) => {
    if (origin === "agent") throw new Error("askOpen: it is waiting on a permission ask");
  }),
}));
vi.mock("@/tauri/commands", () => ({ writePty: h.writePty }));
vi.mock("@/features/viewer/lib/cli-workspace/store/viewer-access", () => ({
  getViewerState: () => ({ aiStatusBySession: { "sid-asking": "needs-permission" } }),
  selectTabBySessionId: () => ({ exit: undefined }),
}));

describe("a chat bind to an agent that is asking", () => {
  it("sends the prime and every Enter nudge as an agent's input, so the ask refuses them", async () => {
    const callbacks = new Map<number, () => void>();
    const timer = {
      set: (fn: () => void, ms: number) => {
        callbacks.set(ms, fn);
        return ms;
      },
      clear: vi.fn(),
    };
    const subscribe = vi.fn(async (_h: (p: AgentMessagePayload) => void) => () => {});
    const live = verifyAgentLive("sid-asking", {
      subscribe,
      timer,
      timeoutMs: 100,
      nudgeMs: 10,
      mintToken: () => "cs-ack-test",
    });
    await vi.waitFor(() => expect(h.writePty).toHaveBeenCalledTimes(1));
    for (let nudge = 2; nudge <= 3; nudge++) {
      callbacks.get(10)?.();
      await vi.waitFor(() => expect(h.writePty).toHaveBeenCalledTimes(nudge));
    }
    callbacks.get(100)?.();
    await expect(live).resolves.toBe(false);
    const [prime, ...nudges] = h.writePty.mock.calls;
    expect(prime[1]).toContain("cs-ack-test");
    expect(nudges.map((call) => call[1])).toEqual(["\r", "\r"]);
    for (const call of h.writePty.mock.calls) expect(call[2]).toBe("agent");
  });
});
