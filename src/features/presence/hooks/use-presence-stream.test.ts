// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/features/viewer/lib/cli-workspace/transport/terminal-launch-source";

import type { ActionEvent } from "../lib/presence-model";
import { usePresenceStore } from "../lib/presence-store";
import { usePresenceStream } from "./use-presence-stream";

vi.mock("@/shared/lib/current-window", () => ({ isMainWindow: () => true }));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));

const row = (sessionId: string, alive: boolean) =>
  ({ handle: `team/${sessionId}`, sessionId, displayName: sessionId, alive }) as unknown as AgentSessionRow;

const step = (session: string): ActionEvent => ({
  kind: "view-action",
  phase: "step",
  tile: "browser:t1",
  what: "click",
  by: { agent: session, session },
  at: Date.now(),
});

const roster = (rows: AgentSessionRow[]) =>
  act(() => useAgentListProjectionStore.setState({ sessions: rows }));
const actsIn = (session: string) => act(() => usePresenceStore.getState().apply(step(session)));
const atWork = (session: string) => session in usePresenceStore.getState().bySession;

beforeEach(() => {
  usePresenceStore.setState({ bySession: {} });
  useAgentListProjectionStore.setState({ sessions: null });
});
afterEach(() => {
  useAgentListProjectionStore.setState({ sessions: null });
});

describe("usePresenceStream", () => {
  it("forgets an agent's presence once its session ends", () => {
    renderHook(() => usePresenceStream());
    roster([row("tab-1", true)]);
    actsIn("tab-1");
    expect(atWork("tab-1")).toBe(true);
    roster([row("tab-1", false)]);
    expect(atWork("tab-1")).toBe(false);
  });

  it("forgets it once the roster drops a session it listed", () => {
    renderHook(() => usePresenceStream());
    roster([row("tab-1", true), row("tab-2", true)]);
    actsIn("tab-1");
    roster([row("tab-2", true)]);
    expect(atWork("tab-1")).toBe(false);
  });

  it("keeps the presence of a session the roster has not listed yet: its row may come later", () => {
    renderHook(() => usePresenceStream());
    roster([row("tab-2", true)]);
    actsIn("tab-1");
    roster([row("tab-2", true)]);
    expect(atWork("tab-1")).toBe(true);
  });
});
