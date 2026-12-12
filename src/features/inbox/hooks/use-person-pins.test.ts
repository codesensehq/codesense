// SPDX-License-Identifier: MIT
import { renderHook, act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { AgentPin } from "@/tauri/commands";

import { usePersonPins } from "./use-person-pins";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

const pin = (messageId: number): AgentPin =>
  ({
    messageId,
    pinnedBy: "human",
    pinnedAtMs: 1_700_000_000_000 + messageId,
    preview: null,
  }) as unknown as AgentPin;

const args = (pins: AgentPin[]) => ({
  team: { org: "acme", team: "core" },
  agentId: "a1",
  storyId: "s1",
  pins,
  apply: () => {},
  sender: () => "lead",
  labelOf: (from: string) => from,
  titleOf: () => "a pin",
  onShowPins: () => {},
});

describe("usePersonPins", () => {
  it("returns the same object across renders that change nothing a row reads", () => {
    const { result, rerender } = renderHook((p: AgentPin[]) => usePersonPins(args(p)), {
      initialProps: [pin(1)],
    });
    const first = result.current;
    expect(first).not.toBeNull();
    // New arrays, new callbacks, the same pins: the object a memoized row compares is the same.
    rerender([pin(1)]);
    rerender([pin(1)]);
    expect(result.current).toBe(first);
  });

  it("returns a new object when a pin is added, and its actions work from any render", () => {
    const { result, rerender } = renderHook((p: AgentPin[]) => usePersonPins(args(p)), {
      initialProps: [pin(1)],
    });
    const first = result.current!;
    rerender([pin(1), pin(2)]);
    expect(result.current).not.toBe(first);
    // An action of the older object still reaches the latest render's.
    act(() => first.dismiss());
    expect(result.current!.note).toBeNull();
  });
});
