// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  calls: [] as string[],
  invoke: vi.fn(async (cmd: string) => {
    io.calls.push(cmd);
  }),
  show: vi.fn(async () => {
    io.calls.push("native show");
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: io.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ show: io.show }) }));
const label = vi.hoisted(() => ({ main: true }));
vi.mock("@/shared/lib/current-window", () => ({ isMainWindow: () => label.main }));

import { MAIN_SHOW_FALLBACK_MS, showMainWindowEventually, showWindow } from "./show-window";

describe("showWindow", () => {
  beforeEach(() => {
    io.calls.length = 0;
  });

  it("calls window_show_self, which marks the window shown before its native show", async () => {
    await showWindow();
    expect(io.calls).toEqual(["window_show_self"]);
    expect(io.show).not.toHaveBeenCalled();
  });
});

describe("showMainWindowEventually", () => {
  beforeEach(() => {
    io.calls.length = 0;
    vi.useFakeTimers();
  });

  it("shows the main window once the fallback passes, when launch never did", async () => {
    label.main = true;
    showMainWindowEventually();
    await vi.advanceTimersByTimeAsync(MAIN_SHOW_FALLBACK_MS - 1);
    expect(io.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(io.calls).toEqual(["window_show_self"]);
    vi.useRealTimers();
  });

  it("does nothing once cancelled, or in another window", async () => {
    label.main = true;
    showMainWindowEventually()();
    label.main = false;
    showMainWindowEventually();
    await vi.advanceTimersByTimeAsync(MAIN_SHOW_FALLBACK_MS * 2);
    expect(io.calls).toEqual([]);
    vi.useRealTimers();
  });
});
