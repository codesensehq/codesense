// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { evictHidden, resetKeepPredicatesForTests } from "@/shared/tiling/tile-keep-alive";
import type { SessionListRow } from "@/tauri/commands";

const hub = vi.hoisted(() => ({
  watchers: 0,
  push: null as null | ((snapshot: { snapshot: unknown[] }) => void),
}));
vi.mock("@/features/dashboard/lib/live-hub", () => ({
  liveHub: {
    watch: (_topic: string, _key: string, on: (s: { snapshot: unknown[] }) => void) => {
      hub.watchers += 1;
      hub.push = on;
      return () => {
        hub.watchers -= 1;
      };
    },
  },
}));

import {
  needsBySession,
  needsYouItemsOf,
  resetNeedsYouSetForTests,
  setNeedsYouRowsForTests,
  waitsNow,
} from "@/features/weft/hooks/use-needs-you-set";

import {
  keepWaitingAgent,
  useAgentWaiting,
  useKeepWaitingAgents,
  useWaitingAgentKeys,
  waitingLine,
} from "./agent-waiting";

const DEV = "agent:acme:default/dev";
const QA = "agent:acme:default/qa";
const row = (name: string, sessionId: string, state: SessionListRow["state"] = "running") =>
  ({
    handle: `_worker/acme/default/${name}`,
    sessionId,
    state,
    displayName: name,
  }) as SessionListRow;

const push = (rows: Record<string, unknown>[]) => act(() => hub.push?.({ snapshot: rows }));

beforeEach(() => {
  resetNeedsYouSetForTests();
  useInboxSessionsStore.setState({ sessions: [row("dev", "s-dev"), row("qa", "s-qa")] });
});
afterEach(() => resetKeepPredicatesForTests());

describe("what an agent waits on", () => {
  it("reads one item per session by the set's one rule: an ask before a question before the rest", () => {
    const by = needsBySession(
      needsYouItemsOf([
        { id: "a", kind: "permission", session: "s-dev" },
        { id: "b", kind: "question", session: "s-dev", question: "which branch?" },
        { id: "c", kind: "merge", session: "s-qa" },
        { id: "d", kind: "question", session: "s-qa", question: "" },
        { id: "e", kind: "failed", session: null },
      ]),
    );
    expect([...by]).toEqual([
      ["s-dev", { kind: "permission", question: null }],
      ["s-qa", { kind: "question", question: null }],
    ]);
  });

  it("words the Waiting line by the question, else by what it waits on", () => {
    expect(waitingLine({ kind: "question", question: "pins per window or per group?" })).toBe(
      "Waiting for you · pins per window or per group?",
    );
    expect(waitingLine({ kind: "permission", question: null })).toBe(
      "Waiting for you · it asks for permission",
    );
    expect(waitingLine({ kind: "question", question: null })).toBe("Waiting for you");
  });

  it("an item about another agent leaves this agent's read as it was", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useAgentWaiting("s-dev");
    });
    push([{ id: "a", kind: "question", session: "s-dev", question: "which branch?" }]);
    expect(result.current).toEqual({ kind: "question", question: "which branch?" });
    const before = renders;
    push([
      { id: "a", kind: "question", session: "s-dev", question: "which branch?" },
      { id: "b", kind: "capped", session: "s-qa" },
    ]);
    expect(renders).toBe(before);
    push([]);
    expect(result.current).toBeNull();
  });

  it("names the waiting tabs among a bar's agent keys, by their running session", () => {
    const { result } = renderHook(() => useWaitingAgentKeys([DEV, QA, "s-shell"]));
    expect(result.current).toEqual([]);
    push([{ id: "b", kind: "capped", session: "s-qa" }]);
    expect(result.current).toEqual([QA]);
  });

  it("watches the set once however many read it, and forgets it with the last", () => {
    const a = renderHook(() => useAgentWaiting("s-dev"));
    const b = renderHook(() => useKeepWaitingAgents());
    expect(hub.watchers).toBe(1);
    push([{ id: "a", kind: "merge", session: "s-dev" }]);
    a.unmount();
    expect(hub.watchers).toBe(1);
    expect(waitsNow("s-dev")).toBe(true);
    b.unmount();
    expect(hub.watchers).toBe(0);
    // Unwatched, the set would go stale: it is forgotten.
    expect(waitsNow("s-dev")).toBe(false);
  });
});

describe("the keep for a waiting agent", () => {
  const hidden = [DEV, ...Array.from({ length: 11 }, (_, i) => `t${i}`)];

  it("never evicts a waiting agent's hidden body, even the least recent", () => {
    const keeper = renderHook(() => useKeepWaitingAgents());
    push([{ id: "a", kind: "permission", session: "s-dev" }]);
    expect(keepWaitingAgent(DEV)).toBe(true);
    expect(evictHidden({ hidden })).toEqual(["t0", "t1"]);
    keeper.unmount();
  });

  it("lets it go once it stops waiting, or its session has exited", () => {
    const keeper = renderHook(() => useKeepWaitingAgents());
    push([]);
    expect(evictHidden({ hidden })).toEqual([DEV, "t0"]);
    push([{ id: "a", kind: "permission", session: "s-dev" }]);
    act(() => useInboxSessionsStore.setState({ sessions: [row("dev", "s-dev", "exited")] }));
    expect(keepWaitingAgent(DEV)).toBe(false);
    keeper.unmount();
  });

  it("keeps nothing once no agent body is mounted", () => {
    renderHook(() => useKeepWaitingAgents()).unmount();
    setNeedsYouRowsForTests([{ id: "a", kind: "merge", session: "s-dev" }]);
    expect(evictHidden({ hidden })).toEqual([DEV, "t0"]);
  });
});
