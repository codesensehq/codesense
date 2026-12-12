// SPDX-License-Identifier: MIT
/** A chord pressed in a satellite's frame reaches `main` twice once `main` has focus: the
 *  satellite forwards its frame copy, and the native menu sends `main` its own. `main` runs the
 *  two as one keystroke, in either order, through its real dispatcher. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Payload = string | { id: string; source: "menu" | "frame" };

const state = vi.hoisted(() => ({ handlers: [] as ((event: { payload: Payload }) => void)[] }));

vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  currentWindowLabel: () => "main",
  isMainWindow: () => true,
  currentWebviewWindow: () => ({
    listen: async (_event: string, handler: (event: { payload: Payload }) => void) => {
      state.handlers.push(handler);
      return () => {};
    },
  }),
}));

import { setDynamicShortcutActions, type ShortcutAction } from "@/shared/lib/shortcuts/registry";

import { useMenuActionListener } from "./menu-listener";

const ID = "test.toggle";
const run = vi.fn();
const TOGGLE: ShortcutAction = {
  id: ID,
  label: "Toggle",
  defaultKeystroke: "",
  scope: "global",
  windowScope: "main",
  run,
};

const deliver = (payload: Payload) => {
  for (const handler of state.handlers) handler({ payload });
};
const FRAME_COPY = { id: ID, source: "frame" as const };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  state.handlers = [];
  run.mockClear();
  setDynamicShortcutActions([TOGGLE]);
  renderHook(() => useMenuActionListener());
  await vi.waitFor(() => expect(state.handlers).toHaveLength(1));
  // Clear the dispatcher's last run from the test before.
  vi.setSystemTime(Date.now() + 10_000);
});

afterEach(() => {
  setDynamicShortcutActions([]);
  vi.useRealTimers();
});

describe("main, given a satellite frame's forwarded copy and the native menu's", () => {
  it.each([
    ["the frame copy first", [FRAME_COPY, ID]],
    ["the menu copy first", [ID, FRAME_COPY]],
  ] as const)("runs the keystroke once, %s", (_order, [first, second]) => {
    act(() => deliver(first));
    vi.setSystemTime(Date.now() + 100);
    act(() => deliver(second));
    expect(run).toHaveBeenCalledOnce();
  });

  it("runs a deliberate second press again", () => {
    act(() => deliver(FRAME_COPY));
    act(() => deliver(ID));
    vi.setSystemTime(Date.now() + 400);
    act(() => deliver(FRAME_COPY));
    expect(run).toHaveBeenCalledTimes(2);
  });
});
