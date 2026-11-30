// SPDX-License-Identifier: MIT
/** Closing `main` flushes its state, then asks Rust what the close does: only `quit`
 *  destroys the window. A hidden `main` with satellites open, the background, and a quit
 *  that first checks the satellites for unsaved edits all keep it. A quit refused because a
 *  satellite is mid-close says so in `main`. */
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  action: "quit" as string | Error,
  flushBeforeQuit: vi.fn(async () => {
    mocks.order.push("flush");
  }),
  destroy: vi.fn(async () => {
    mocks.order.push("destroy");
  }),
}));

vi.mock("@/features/dashboard/lib/quit-flush", () => ({ flushBeforeQuit: mocks.flushBeforeQuit }));

vi.mock("@/tauri/commands", () => ({
  windowMainCloseAction: async () => {
    mocks.order.push("ask");
    if (mocks.action instanceof Error) throw mocks.action;
    return mocks.action;
  },
}));

import { onMainCloseRequested, onQuitRefused } from "./main-close";

const info = vi.spyOn(toast, "info").mockImplementation(() => "");

const event = () => ({
  preventDefault: vi.fn(() => {
    mocks.order.push("prevent");
  }),
});

beforeEach(() => {
  mocks.order = [];
  mocks.action = "quit";
  vi.clearAllMocks();
});

describe("onMainCloseRequested", () => {
  it("on quit, flushes, asks, then destroys main", async () => {
    await onMainCloseRequested(event(), mocks.destroy);
    expect(mocks.order).toEqual(["prevent", "flush", "ask", "destroy"]);
  });

  it.each(["default", "hide_main", "check_then_quit"])("on %s, keeps main", async (action) => {
    mocks.action = action;
    await onMainCloseRequested(event(), mocks.destroy);
    expect(mocks.order).toEqual(["prevent", "flush", "ask"]);
    expect(mocks.destroy).not.toHaveBeenCalled();
  });

  it("keeps main when Rust cannot answer", async () => {
    mocks.action = new Error("ipc down");
    await onMainCloseRequested(event(), mocks.destroy);
    expect(mocks.destroy).not.toHaveBeenCalled();
  });
});

describe("onQuitRefused", () => {
  it("a satellite mid-close says a window is closing", () => {
    onQuitRefused({ reason: "busy" });
    expect(info).toHaveBeenCalledWith("A window is closing; try again");
  });
});
