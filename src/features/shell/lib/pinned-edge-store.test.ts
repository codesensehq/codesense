// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const bus = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  unlisten: vi.fn(),
}));
const pins = vi.hoisted(() => ({ read: vi.fn(async () => ["agent:acme:new/lead"]) }));

vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: async (
    event: string,
    scope: string,
    handler: (e: { payload: unknown }) => void,
  ) => {
    bus.handlers.set(`${event} ${scope}`, handler);
    return bus.unlisten;
  },
}));
vi.mock("@/shared/stores/window-pins", () => ({
  readWindowPins: pins.read,
  writeWindowPins: vi.fn(),
}));

import { WINDOW_PINS_CHANGED_EVENT } from "@/tauri/events";

import { followPinRewrites, usePinnedEdge } from "./pinned-edge-store";

afterEach(() => {
  bus.handlers.clear();
  bus.unlisten.mockReset();
  pins.read.mockClear();
  usePinnedEdge.setState({ pins: [] });
});

describe("followPinRewrites", () => {
  it("reads this window's pins again when a rename rewrote its org's pins, and only then", async () => {
    const stop = followPinRewrites("acme");
    await vi.waitFor(() =>
      expect(bus.handlers.has(`${WINDOW_PINS_CHANGED_EVENT} every-window`)).toBe(true),
    );
    const fire = bus.handlers.get(`${WINDOW_PINS_CHANGED_EVENT} every-window`)!;

    fire({ payload: { org: "beta" } });
    expect(pins.read).not.toHaveBeenCalled();

    fire({ payload: { org: "acme" } });
    await vi.waitFor(() => expect(usePinnedEdge.getState().pins).toEqual(["agent:acme:new/lead"]));
    expect(pins.read).toHaveBeenCalledTimes(1);

    stop();
    await vi.waitFor(() => expect(bus.unlisten).toHaveBeenCalledTimes(1));
  });
});
