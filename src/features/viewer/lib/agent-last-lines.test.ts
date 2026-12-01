// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A plain function, not a mock: the host's answer for each read.
const host = vi.hoisted(() => ({ answer: (): Promise<{ text: string }> => new Promise(() => {}) }));
vi.mock("@/tauri/commands", () => ({ readTerminalText: () => host.answer() }));
vi.mock("@/features/viewer/lib/cli-workspace/store/viewer-access", () => ({
  getViewerState: () => ({ terminalLayout: null }),
}));

import { useTerminalLastLines } from "./agent-last-lines";

const flush = () => act(async () => {});

const offline = () => Promise.reject(new Error("offline"));

beforeEach(() => {
  host.answer = () => new Promise(() => {});
});

describe("useTerminalLastLines", () => {
  it("has no lines when the host can't be read and nothing was read before", async () => {
    host.answer = offline;
    const { result } = renderHook(() => useTerminalLastLines("tab-never-read"));
    await flush();
    expect(result.current).toBeNull();
  });

  it("keeps the last read once the host can't be reached", async () => {
    host.answer = async () => ({ text: "one\ntwo\n" });
    const first = renderHook(() => useTerminalLastLines("tab-read"));
    await flush();
    expect(first.result.current).toEqual(["one", "two"]);
    first.unmount();
    host.answer = offline;
    const again = renderHook(() => useTerminalLastLines("tab-read"));
    await flush();
    expect(again.result.current).toEqual(["one", "two"]);
  });
});
