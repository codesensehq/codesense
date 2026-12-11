// SPDX-License-Identifier: MIT
/**
 * The inbox read keeps its last read by key across mounts: a chat that mounts again opens on
 * what it last showed and reads anew behind it, so it never says Loading for a chat already read.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every listener of each event, so a test can fire the inbox's change events.
const listeners = vi.hoisted(() => new Map<string, Set<() => void>>());
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: (event: string, _scope: string, handler: () => void) => {
    const set = listeners.get(event) ?? new Set();
    listeners.set(event, set);
    set.add(handler);
    return Promise.resolve(() => set.delete(handler));
  },
}));
const fire = (event: string) => listeners.get(event)?.forEach((handler) => handler());

import { AGENT_INBOX_CHANGED_EVENT, AGENT_STATE_CHANGED_EVENT } from "@/tauri/events";
import { reuseMessages } from "../model";
import { resetInboxReadsForTests } from "./inbox-read-cache";
import { useInboxRead } from "./use-inbox-read";

type Dto = { text: string };
const reads: string[] = [];
let answer: Record<string, Dto> = {};
const load = async (key: string) => {
  reads.push(key);
  return { dto: answer[key] ?? { text: key }, source: "live" as never };
};
const flush = () => act(async () => {});

beforeEach(() => {
  resetInboxReadsForTests();
  listeners.clear();
  reads.length = 0;
  answer = {};
});
afterEach(() => resetInboxReadsForTests());

describe("useInboxRead across mounts", () => {
  it("a key read once opens loaded on its next mount, and still reads anew", async () => {
    const first = renderHook(() => useInboxRead<Dto>("a", load));
    expect(first.result.current.data).toBeNull();
    await flush();
    expect(first.result.current.data).toEqual({ text: "a" });
    first.unmount();

    answer = { a: { text: "a, again" } };
    const again = renderHook(() => useInboxRead<Dto>("a", load));
    // Loaded at once: what was last read, before the new read lands.
    expect(again.result.current.data).toEqual({ text: "a" });
    await flush();
    expect(again.result.current.data).toEqual({ text: "a, again" });
    expect(reads).toEqual(["a", "a"]);
  });

  it("a key never read starts empty, and a switch to one read elsewhere shows that read", async () => {
    const other = renderHook(() => useInboxRead<Dto>("b", load));
    await flush();
    other.unmount();

    const hook = renderHook(({ key }: { key: string }) => useInboxRead<Dto>(key, load), {
      initialProps: { key: "c" },
    });
    expect(hook.result.current.data).toBeNull();
    await flush();
    expect(hook.result.current.data).toEqual({ text: "c" });
    hook.rerender({ key: "b" });
    expect(hook.result.current.data).toEqual({ text: "b" });
  });

  it("a key whose read failed on a fresh mount shows no stale data under the error", async () => {
    const failing = async (key: string) => {
      reads.push(key);
      throw new Error("no inbox");
    };
    const hook = renderHook(() => useInboxRead<Dto>("d", failing));
    await flush();
    expect(hook.result.current.data).toBeNull();
    expect(hook.result.current.error).toBe("no inbox");
  });
});

describe("useInboxRead shares and coalesces its reads", () => {
  const settle = () => act(() => new Promise((done) => setTimeout(done, 120)));

  it("a burst of change events reads the inbox once", async () => {
    renderHook(() => useInboxRead<Dto>("e", load));
    await flush();
    expect(reads).toEqual(["e"]);
    for (let n = 0; n < 10; n++) {
      fire(AGENT_INBOX_CHANGED_EVENT);
      fire(AGENT_STATE_CHANGED_EVENT);
    }
    await settle();
    expect(reads).toEqual(["e", "e"]);
  });

  it("two readers of one inbox share each read", async () => {
    const first = renderHook(() => useInboxRead<Dto>("f", load));
    const second = renderHook(() => useInboxRead<Dto>("f", load));
    await flush();
    expect(reads).toEqual(["f"]);
    fire(AGENT_INBOX_CHANGED_EVENT);
    await settle();
    expect(reads).toEqual(["f", "f"]);
    expect(second.result.current.data).toBe(first.result.current.data);
  });

  it("a read that changed nothing keeps what shows it as it was", async () => {
    type Chat = { messages: { id: string; team: { org: string; team: string }; text: string }[] };
    const chat = async () => ({
      dto: { messages: [{ id: "m1", team: { org: "acme", team: "dev" }, text: "hello" }] },
      source: "live" as never,
    });
    const keep = reuseMessages as unknown as (prev: Chat | null, next: Chat) => Chat;
    const hook = renderHook(() => useInboxRead<Chat>("g", chat, undefined, keep));
    await flush();
    const shown = hook.result.current.data;
    fire(AGENT_STATE_CHANGED_EVENT);
    await settle();
    expect(hook.result.current.data).toBe(shown);
  });
});
