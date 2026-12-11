// SPDX-License-Identifier: MIT
/**
 * A Browser tab's "‹Name› is driving" with Take over: shown while an agent acts in the tab and for
 * a moment after, gone otherwise; Take over asks the engine to stop the agent's op.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const takeOver = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  browserTakeOver: takeOver,
}));

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";

import type { AgentPresence, PresenceBySession } from "../lib/presence-model";
import { usePresenceStore } from "../lib/presence-store";
import { BrowserDriving, driverOf } from "./browser-driving";

const TILE = "browser:t1";
const presence = (over: Partial<AgentPresence>): AgentPresence => ({
  session: "tab-ada",
  agent: "Ada",
  tile: TILE,
  app: "browser",
  target: null,
  what: "click",
  why: null,
  at: 1_000,
  step: null,
  paused: false,
  rect: null,
  log: [],
  ...over,
});

beforeEach(() => {
  takeOver.mockClear();
  usePresenceStore.setState({ bySession: {} });
  useAgentListProjectionStore.setState({
    sessions: [
      {
        handle: "team/ada",
        sessionId: "tab-ada",
        displayName: "Ada",
        kind: "interactive",
        alive: true,
        avatar: null,
        agentRevision: null,
        effectiveStatus: "running",
        launcher: null,
        startedWith: null,
      },
    ],
  } as never);
});

describe("driverOf", () => {
  it("is the agent whose op runs in the tab, or that acted there a moment ago", () => {
    const running: PresenceBySession = {
      "tab-ada": presence({ at: 0, log: [{ phase: "started" } as never] }),
    };
    expect(driverOf(running, TILE, 60_000)?.session).toBe("tab-ada");
    const recent = { "tab-ada": presence({ at: 1_000 }) };
    expect(driverOf(recent, TILE, 2_500)?.session).toBe("tab-ada");
    expect(driverOf(recent, TILE, 3_500)).toBeNull();
    expect(driverOf(recent, "browser:other", 1_500)).toBeNull();
  });
});

describe("BrowserDriving", () => {
  it("says who drives, and Take over stops it", () => {
    vi.useFakeTimers({ now: 1_500 });
    act(() => usePresenceStore.setState({ bySession: { "tab-ada": presence({}) } }));
    render(<BrowserDriving tile={TILE} />);
    expect(screen.getByText("Ada is driving")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    expect(takeOver).toHaveBeenCalledWith(TILE);
    vi.useRealTimers();
  });

  it("shows nothing while no agent acts in the tab", () => {
    const { container } = render(<BrowserDriving tile={TILE} />);
    expect(container.textContent).toBe("");
  });
});
