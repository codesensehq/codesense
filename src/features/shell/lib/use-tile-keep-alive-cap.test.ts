// SPDX-License-Identifier: MIT
/**
 * The hidden-body cap in a satellite, through the real pressure subscription: the watchdog's
 * sample covers every window's renderer, so a satellite's cap halves and returns like `main`'s.
 */
import { act, renderHook } from "@/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { VIEWER_PERF } from "@/shared/lib/viewer-perf-config";

const tauri = vi.hoisted(() => ({
  handler: null as ((event: { payload: { over: boolean } }) => void) | null,
}));
vi.mock("@/shared/lib/current-window", () => ({
  isMainWindow: () => false,
  currentWindowLabel: () => "satellite-1",
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => Promise.resolve(true),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_event: string, handler: (e: { payload: { over: boolean } }) => void) => {
    tauri.handler = handler;
    return () => {};
  }),
}));
vi.mock("@/tauri/commands", () => ({
  rendererMemoryPressureState: () => Promise.resolve(false),
}));

import { useTileKeepAliveCap } from "./use-tile-keep-alive-cap";

beforeEach(() => {
  tauri.handler = null;
});

async function settle() {
  await act(async () => {
    for (let n = 0; n < 5; n++) await Promise.resolve();
  });
}

describe("useTileKeepAliveCap in a satellite", () => {
  it("halves the cap under pressure and restores it when pressure clears", async () => {
    const { result } = renderHook(() => useTileKeepAliveCap());
    await settle();
    expect(result.current).toBe(VIEWER_PERF.tileKeepAliveMaxHidden);
    expect(tauri.handler).not.toBeNull();
    act(() => tauri.handler!({ payload: { over: true } }));
    expect(result.current).toBe(VIEWER_PERF.tileKeepAlivePressureMaxHidden);
    act(() => tauri.handler!({ payload: { over: false } }));
    expect(result.current).toBe(VIEWER_PERF.tileKeepAliveMaxHidden);
  });
});
