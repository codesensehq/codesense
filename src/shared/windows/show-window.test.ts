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

import { showWindow } from "./show-window";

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
