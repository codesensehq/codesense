// SPDX-License-Identifier: MIT
/** Next Window focuses the window after the calling one in `window_list` order, wrapping through
 *  `main`. It runs in the focused window (a satellite's runner handles it there) and has no
 *  default chord. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WindowRow } from "@/tauri/commands";

const state = vi.hoisted(() => ({ rows: [] as WindowRow[], focused: [] as string[] }));

vi.mock("@/tauri/commands", () => ({
  windowList: async () => state.rows,
  windowFocus: async (label: string) => {
    state.focused.push(label);
  },
}));

import { NEXT_WINDOW_ACTION, nextWindowLabel } from "./next-window-action";

const row = (label: string, number: number): WindowRow => ({
  label,
  kind: label === "main" ? "main" : "satellite",
  title: "Window",
  number,
});

const MAIN = row("main", 1);
const TWO = row("pane-z", 2);
const THREE = row("pane-a", 3);

beforeEach(() => {
  state.rows = [MAIN, TWO, THREE];
  state.focused = [];
});

describe("nextWindowLabel", () => {
  it("is the window after the calling one, in list order", () => {
    expect(nextWindowLabel(state.rows, "main")).toBe("pane-z");
    expect(nextWindowLabel(state.rows, "pane-z")).toBe("pane-a");
  });

  it("wraps from the last window through main", () => {
    expect(nextWindowLabel(state.rows, "pane-a")).toBe("main");
  });

  it("is null with only main open", () => {
    expect(nextWindowLabel([MAIN], "main")).toBeNull();
  });

  it("starts at the first window when the caller isn't listed", () => {
    expect(nextWindowLabel(state.rows, "pane-gone")).toBe("main");
  });
});

describe("NEXT_WINDOW_ACTION", () => {
  it("is a focused, unbound global action", () => {
    expect(NEXT_WINDOW_ACTION).toMatchObject({
      id: "window.next",
      label: "Next Window",
      defaultKeystroke: "",
      scope: "global",
      windowScope: "focused",
    });
  });

  it("from main focuses the first satellite", async () => {
    NEXT_WINDOW_ACTION.run();
    await vi.waitFor(() => expect(state.focused).toEqual(["pane-z"]));
  });

  it("in a satellite focuses the window after it and reports done", async () => {
    expect(NEXT_WINDOW_ACTION.satellite?.({ label: "pane-z", kind: "tab" }, () => {})).toBe("done");
    await vi.waitFor(() => expect(state.focused).toEqual(["pane-a"]));
  });

  it("in the last satellite wraps to main", async () => {
    expect(NEXT_WINDOW_ACTION.satellite?.({ label: "pane-a", kind: "tab" }, () => {})).toBe("done");
    await vi.waitFor(() => expect(state.focused).toEqual(["main"]));
  });

  it("focuses nothing with only main open", async () => {
    state.rows = [MAIN];
    NEXT_WINDOW_ACTION.run();
    await new Promise((r) => setTimeout(r, 0));
    expect(state.focused).toEqual([]);
  });
});
