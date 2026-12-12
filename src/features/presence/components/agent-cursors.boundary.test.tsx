// SPDX-License-Identifier: MIT
/**
 * A render error in the agents' cursors stays in them: the rest of the window stays mounted (under
 * the root boundary alone, the whole app shell unmounted), and the person is told once.
 */
import { act, render, screen } from "@/test-utils";
import { afterEach, expect, it, vi } from "vitest";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", async (actual) => ({
  ...(await actual<typeof import("sonner")>()),
  toast: { error: toastError, info: vi.fn(), success: vi.fn() },
}));
const broken = vi.hoisted(() => ({ on: false }));
vi.mock("../lib/presence-item", async (actual) => {
  const real = await actual<typeof import("../lib/presence-item")>();
  return {
    ...real,
    presenceItemOf: (...args: Parameters<typeof real.presenceItemOf>) => {
      if (broken.on) throw new Error("presence render failed");
      return real.presenceItemOf(...args);
    },
  };
});

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/features/viewer/lib/cli-workspace/transport/terminal-launch-source";
import { usePresenceStore } from "../lib/presence-store";
import { AgentCursors } from "./agent-cursors";

const MIRA = {
  handle: "team/mira",
  sessionId: "tab-1",
  avatar: null,
  agentRevision: null,
  displayName: "Mira",
  effectiveStatus: "running",
} as unknown as AgentSessionRow;

afterEach(() => {
  broken.on = false;
  usePresenceStore.setState({ bySession: {} });
  useAgentListProjectionStore.setState({ sessions: null });
});

it("a render error in the cursors leaves the rest of the window mounted, and says so once", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    useAgentListProjectionStore.setState({ sessions: [MIRA] });
    render(
      <>
        <AgentCursors />
        <p>the app shell</p>
      </>,
    );
    broken.on = true;
    act(() =>
      usePresenceStore.getState().apply({
        kind: "view-action",
        phase: "step",
        tile: "doc:a",
        what: "click",
        target: { ref: "e4", role: "button", name: "Send" },
        rect: { x: 100, y: 50, w: 120, h: 24 },
        by: { agent: "Mira", session: "tab-1" },
        at: Date.now(),
      }),
    );
    expect(screen.getByText("the app shell")).toBeTruthy();
    expect(toastError).toHaveBeenCalledTimes(1);
  } finally {
    errors.mockRestore();
  }
});
