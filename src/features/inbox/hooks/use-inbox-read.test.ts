// SPDX-License-Identifier: MIT
/**
 * The inbox read keeps its last read by key across mounts: a chat that mounts again opens on
 * what it last showed and reads anew behind it, so it never says Loading for a chat already read.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: () => Promise.resolve(() => {}),
}));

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
