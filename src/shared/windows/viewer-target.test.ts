// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ main: false }));
vi.mock("@/shared/lib/current-window", async (original) => ({
  ...(await original<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => h.main,
}));

import table from "../../../src-tauri/src/windows/fixtures/viewer-target.json";

import { installSliceSource, type SliceView } from "./slice";
import { opensInMain, viewerTarget } from "./viewer-target";

interface Row {
  name: string;
  window: "main" | "satellite";
  shell: boolean;
  shows: string | null;
  target: "main" | "caller";
}

const slice = (row: Row): SliceView => ({
  label: row.window === "main" ? "main" : "pane-3",
  layoutRef: row.shows,
  items: [],
  shell: row.shell,
});

let uninstall = () => {};
afterEach(() => {
  uninstall();
  h.main = false;
});

describe("the shared viewer table", () => {
  it.each(table.rows as Row[])("$name opens in $target", (row) => {
    expect(viewerTarget(row.window, slice(row))).toBe(row.target);
    h.main = row.window === "main";
    uninstall = installSliceSource({ current: () => slice(row), subscribe: () => () => {} });
    expect(opensInMain()).toBe(row.window === "satellite" && row.target === "main");
  });

  it("a pending shell window, or one with no slice yet, opens in main", () => {
    expect(viewerTarget("satellite", { shell: true, pending: true })).toBe("main");
    expect(viewerTarget("satellite", null)).toBe("main");
    expect(opensInMain()).toBe(true);
  });
});
