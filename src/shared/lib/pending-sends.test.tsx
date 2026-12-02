// SPDX-License-Identifier: MIT
import { act, render, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { describe, expect, it } from "vitest";

import {
  beginSend,
  discardSend,
  markFailed,
  markStored,
  retrySend,
  seenSends,
  usePendingSends,
  type PendingSend,
} from "./pending-sends";

const noop = async () => {};
type Msg = { id: number; clientId?: string };
const seenOf = (messages: Msg[]) =>
  seenSends(
    messages,
    (m) => m.id,
    (m) => m.clientId,
  );

describe("pending sends", () => {
  it("shows a send at once, then drops it when the thread shows it by client id", () => {
    const scope = "t-client-id";
    const { result, rerender } = renderHook(({ seen }) => usePendingSends(scope, seen), {
      initialProps: { seen: seenOf([]) },
    });
    let sent!: ReturnType<typeof beginSend>;
    act(() => {
      sent = beginSend(scope, "hello", noop);
    });
    expect(result.current.map((p) => [p.clientId, p.text, p.status])).toEqual([
      [sent.clientId, "hello", "sending"],
    ]);
    // The push lands before the send returns: matched by client id, no duplicate.
    rerender({ seen: seenOf([{ id: 7, clientId: sent.clientId }]) });
    expect(result.current).toEqual([]);
    act(() => markStored(scope, sent.clientId, 7));
    expect(result.current).toEqual([]);
  });

  it("drops it by message id once the send has returned and the thread shows the message", () => {
    const scope = "t-message-id";
    const { result, rerender } = renderHook(({ seen }) => usePendingSends(scope, seen), {
      initialProps: { seen: seenOf([]) },
    });
    let sent!: ReturnType<typeof beginSend>;
    act(() => {
      sent = beginSend(scope, "hello", noop);
    });
    act(() => markStored(scope, sent.clientId, 9));
    // The send is done but the thread has not read it back: still one row.
    expect(result.current).toHaveLength(1);
    rerender({ seen: seenOf([{ id: 9 }]) });
    expect(result.current).toEqual([]);
  });

  it("keeps two quick sends apart and in order", () => {
    const scope = "t-two";
    const { result, rerender } = renderHook(({ seen }) => usePendingSends(scope, seen), {
      initialProps: { seen: seenOf([]) },
    });
    let a!: ReturnType<typeof beginSend>;
    let b!: ReturnType<typeof beginSend>;
    act(() => {
      a = beginSend(scope, "one", noop);
      b = beginSend(scope, "two", noop);
    });
    expect(result.current.map((p) => p.text)).toEqual(["one", "two"]);
    rerender({ seen: seenOf([{ id: 1, clientId: a.clientId }]) });
    expect(result.current.map((p) => p.text)).toEqual(["two"]);
    rerender({
      seen: seenOf([
        { id: 1, clientId: a.clientId },
        { id: 2, clientId: b.clientId },
      ]),
    });
    expect(result.current).toEqual([]);
  });

  it("keeps a failed send with its text, retries under the same client id, and dismisses it", async () => {
    const scope = "t-failed";
    const seen = seenOf([]);
    const { result } = renderHook(() => usePendingSends(scope, seen));
    const delivered: PendingSend[] = [];
    let sent!: ReturnType<typeof beginSend>;
    await act(async () => {
      sent = beginSend(scope, "keep me", async (send) => {
        delivered.push(send);
      });
    });
    act(() => markFailed(scope, sent.clientId, "offline"));
    expect(result.current[0]).toMatchObject({
      text: "keep me",
      status: "failed",
      error: "offline",
      retryable: true,
    });
    await act(async () => retrySend(scope, sent.clientId));
    expect(delivered.map((d) => [d.clientId, d.text])).toEqual([
      [sent.clientId, "keep me"],
      [sent.clientId, "keep me"],
    ]);
    expect(result.current[0]).toMatchObject({ status: "sending", error: null });
    // Only a failed row is retried: a second press while it sends does nothing.
    await act(async () => retrySend(scope, sent.clientId));
    expect(delivered).toHaveLength(2);
    act(() => markFailed(scope, sent.clientId, "refused", false));
    expect(result.current[0]).toMatchObject({ retryable: false });
    act(() => discardSend(scope, sent.clientId));
    expect(result.current).toEqual([]);
  });

  it("keeps a row's identity while another send changes, so its row does not render again", () => {
    const scope = "t-identity";
    const seen = seenOf([]);
    const { result } = renderHook(() => usePendingSends(scope, seen));
    act(() => {
      beginSend(scope, "first", noop);
    });
    const first = result.current[0];
    act(() => {
      beginSend(scope, "second", noop);
    });
    expect(result.current[0]).toBe(first);
  });

  it("keeps a thread's failure while another thread is shown", () => {
    const seen = seenOf([]);
    let sent!: ReturnType<typeof beginSend>;
    const a = renderHook(() => usePendingSends("t-keep-a", seen));
    act(() => {
      sent = beginSend("t-keep-a", "text", noop);
      markFailed("t-keep-a", sent.clientId, "offline");
    });
    a.unmount();
    const b = renderHook(() => usePendingSends("t-keep-b", seen));
    expect(b.result.current).toEqual([]);
    const back = renderHook(() => usePendingSends("t-keep-a", seen));
    expect(back.result.current[0]).toMatchObject({ text: "text", status: "failed" });
  });

  it("delivers a thread's sends one after another, so they are stored in the order typed", async () => {
    const scope = "t-chain";
    const started: string[] = [];
    const settle: Array<() => void> = [];
    const deliver = (send: PendingSend) =>
      new Promise<void>((resolve) => {
        started.push(send.text);
        settle.push(() => {
          markStored(scope, send.clientId, started.length);
          resolve();
        });
      });
    await act(async () => {
      beginSend(scope, "first", deliver);
      beginSend(scope, "second", deliver);
      beginSend("t-chain-other", "elsewhere", deliver);
    });
    // The second waits for the first; another thread's send does not.
    expect(started).toEqual(["first", "elsewhere"]);
    await act(async () => settle[0]());
    expect(started).toEqual(["first", "elsewhere", "second"]);
  });

  it("goes on with a thread's queue after a delivery that throws", async () => {
    const scope = "t-chain-throw";
    const started: string[] = [];
    await act(async () => {
      beginSend(scope, "one", async () => {
        started.push("one");
        throw new Error("boom");
      });
      beginSend(scope, "two", async () => void started.push("two"));
    });
    expect(started).toEqual(["one", "two"]);
  });

  it("keeps a send begun between the render and its effect", () => {
    const scope = "t-between";
    // A send the thread already shows is in the store when the hook first renders.
    let shown!: PendingSend;
    act(() => {
      shown = beginSend(scope, "shown", noop);
    });
    const seen = seenOf([{ id: 1, clientId: shown.clientId }]);
    let began = false;
    function Probe() {
      const rows = usePendingSends(scope, seen);
      // A layout effect runs after the render and before the hook's own effect.
      useLayoutEffect(() => {
        if (began) return;
        began = true;
        beginSend(scope, "late", noop);
      });
      return <output>{rows.map((p) => p.text).join(",")}</output>;
    }
    const { container } = render(<Probe />);
    // The stale snapshot (the shown send alone) must not overwrite the late one.
    expect(container.querySelector("output")?.textContent).toBe("late");
  });
});
