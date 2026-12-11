// SPDX-License-Identifier: MIT
/**
 * The host's needs-you set read by session: one watch of the `needsYou` topic for every reader,
 * ended with the last; a session's first item by rank; and a change about another session
 * redraws no reader.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { liveHub, type HubSnapshot } from "@/features/dashboard/lib/live-hub";

import { resetNeedsYouSetForTests, useWaitingBySession, useOpenItemOf } from "./use-needs-you-set";

const hub = { push: (_rows: Record<string, unknown>[]) => {}, watches: 0, stops: 0 };

beforeEach(() => {
  resetNeedsYouSetForTests();
  Object.assign(hub, { watches: 0, stops: 0 });
  vi.spyOn(liveHub, "watch").mockImplementation((topic, viewKey, callback) => {
    expect([topic, viewKey]).toEqual(["needsYou", "all"]);
    hub.watches++;
    hub.push = (rows) => callback({ snapshot: rows } as HubSnapshot);
    return () => void hub.stops++;
  });
});

describe("the needs-you set by session", () => {
  it("a reader of every session (the roster) keeps the set read on its own, no agent tile open", () => {
    const { result, unmount } = renderHook(() => useWaitingBySession());
    expect(hub.watches).toBe(1);
    act(() =>
      hub.push([
        { id: "a", kind: "merge", session: "s1" },
        { id: "b", kind: "question", session: "s1", question: "which branch?" },
      ]),
    );
    expect([...result.current]).toEqual([["s1", { kind: "question", question: "which branch?" }]]);
    unmount();
    expect(hub.stops).toBe(1);
  });

  it("is one watch for every reader, ended with the last", () => {
    const a = renderHook(() => useOpenItemOf("s1"));
    const b = renderHook(() => useOpenItemOf("s2"));
    expect(hub.watches).toBe(1);
    a.unmount();
    expect(hub.stops).toBe(0);
    b.unmount();
    expect(hub.stops).toBe(1);
  });

  it("gives a session's first item by rank, with its question", () => {
    const { result } = renderHook(() => useOpenItemOf("s1"));
    expect(result.current).toEqual({ kind: null, question: null });
    act(() =>
      hub.push([
        { id: "inbox:9", kind: "merge", session: "s1" },
        { id: "inbox:8", kind: "question", session: "s1", question: "Which DB?" },
        { id: "agent:s2:permission", kind: "permission", session: "s2" },
      ]),
    );
    expect(result.current).toEqual({ kind: "question", question: "Which DB?" });
    act(() => hub.push([{ id: "agent:s1:permission", kind: "permission", session: "s1" }]));
    expect(result.current).toEqual({ kind: "permission", question: null });
  });

  it("skips rows it cannot read, and a change about another session redraws nothing", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useOpenItemOf("s1");
    });
    act(() =>
      hub.push([
        { id: "x", kind: "unknown", session: "s1" },
        { id: "y", kind: "failed" },
      ]),
    );
    expect(result.current.kind).toBeNull();
    const before = renders;
    act(() => hub.push([{ id: "agent:s2:capped", kind: "capped", session: "s2" }]));
    expect(renders).toBe(before);
  });
});
