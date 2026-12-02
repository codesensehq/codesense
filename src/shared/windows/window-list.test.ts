// SPDX-License-Identifier: MIT
import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyWindowList, resetWindowListForTests, windowNumberOf } from "./window-list";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const rows = (...numbers: [string, number][]) =>
  numbers.map(([label, number]) => ({
    label,
    kind: label === "main" ? ("main" as const) : ("satellite" as const),
    title: "Window",
    number,
  }));

afterEach(() => {
  resetWindowListForTests();
  vi.mocked(invoke).mockReset();
});

describe("windowNumberOf", () => {
  it("seeds the list from window_list once, and reads the row's number, not its place", async () => {
    vi.mocked(invoke).mockResolvedValue(rows(["main", 1], ["sat-3", 3]));
    expect(await windowNumberOf("sat-3")).toBe(3);
    expect(await windowNumberOf("main")).toBe(1);
    expect(vi.mocked(invoke).mock.calls.filter(([c]) => c === "window_list")).toHaveLength(1);
  });

  it("keeps a window's number when another closes, and a new window takes the free one", async () => {
    applyWindowList(rows(["main", 1], ["sat-2", 2], ["sat-3", 3]));
    expect(await windowNumberOf("sat-3")).toBe(3);
    applyWindowList(rows(["main", 1], ["sat-3", 3]));
    expect(await windowNumberOf("sat-3")).toBe(3);
    applyWindowList(rows(["main", 1], ["sat-4", 2], ["sat-3", 3]));
    expect(await windowNumberOf("sat-4")).toBe(2);
    expect(invoke).not.toHaveBeenCalledWith("window_list", undefined);
  });

  it("falls back to the window's slice for a label the list doesn't name", async () => {
    applyWindowList(rows(["main", 1]));
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "window_get_slice" ? { number: 5 } : null,
    );
    expect(await windowNumberOf("sat-5")).toBe(5);
  });

  it("an event heard while the seed is in flight wins over the seed", async () => {
    let answer: (value: unknown) => void = () => undefined;
    vi.mocked(invoke).mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const read = windowNumberOf("sat-2");
    applyWindowList(rows(["main", 1], ["sat-2", 4]));
    answer(rows(["main", 1], ["sat-2", 2]));
    expect(await read).toBe(4);
  });
});
