// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { filterWorkspaceRows, isFiltered } from "./workspace-list-filter";

const row = (id: string, name: string, open = true) => ({ id, name, open });
const ROWS = [
  row("ws:a", "Alpha"),
  row("ws:b", "Beta leads", false),
  row("ws:c", "Gamma"),
  row("ws:d", "Delta leads"),
];
const PARENTS: Record<string, string> = { "ws:b": "ws:a", "ws:d": "ws:a" };
const parentOf = (id: string) => PARENTS[id];
const ids = (page: { workspaces: { id: string }[] }) => page.workspaces.map((w) => w.id);

describe("workspace_list's filters", () => {
  it("asks for no filter with no arguments, so the reply stays as it was", () => {
    expect(isFiltered({})).toBe(false);
    expect(isFiltered({ open: false })).toBe(true);
  });

  it("keeps the open or the closed ones", () => {
    expect(ids(filterWorkspaceRows(ROWS, { open: false }, parentOf))).toEqual(["ws:b"]);
    expect(ids(filterWorkspaceRows(ROWS, { open: true }, parentOf))).toEqual([
      "ws:a",
      "ws:c",
      "ws:d",
    ]);
  });

  it('keeps a parent\'s direct children, named by id or name, or the top level with ""', () => {
    expect(ids(filterWorkspaceRows(ROWS, { parent: "ws:a" }, parentOf))).toEqual(["ws:b", "ws:d"]);
    expect(ids(filterWorkspaceRows(ROWS, { parent: "Alpha" }, parentOf))).toEqual(["ws:b", "ws:d"]);
    expect(ids(filterWorkspaceRows(ROWS, { parent: "alpha" }, parentOf))).toEqual(["ws:b", "ws:d"]);
    expect(ids(filterWorkspaceRows(ROWS, { parent: "" }, parentOf))).toEqual(["ws:a", "ws:c"]);
  });

  it("searches names ignoring case, and combines with the other filters", () => {
    expect(ids(filterWorkspaceRows(ROWS, { query: "LEADS" }, parentOf))).toEqual(["ws:b", "ws:d"]);
    expect(ids(filterWorkspaceRows(ROWS, { query: "leads", open: true }, parentOf))).toEqual([
      "ws:d",
    ]);
  });

  it("pages with limit and the reply's nextCursor, the last page with none", () => {
    const first = filterWorkspaceRows(ROWS, { limit: 3 }, parentOf);
    expect(ids(first)).toEqual(["ws:a", "ws:b", "ws:c"]);
    expect(first.nextCursor).toBe("ws:c");
    const last = filterWorkspaceRows(ROWS, { limit: 3, cursor: first.nextCursor }, parentOf);
    expect(ids(last)).toEqual(["ws:d"]);
    expect(last.nextCursor).toBeUndefined();
  });

  it("refuses a cursor no longer listed rather than starting over at the first page", () => {
    expect(() => filterWorkspaceRows(ROWS, { limit: 3, cursor: "ws:deleted" }, parentOf)).toThrow(
      "no longer listed",
    );
  });

  it("filters 500 workspaces fast", () => {
    const many = Array.from({ length: 500 }, (_, i) => row(`ws:w${i}`, `Work ${i}`, i % 2 === 0));
    const started = performance.now();
    for (let n = 0; n < 50; n += 1)
      filterWorkspaceRows(many, { open: true, query: "work 4" }, () => undefined);
    expect(performance.now() - started).toBeLessThan(500);
    expect(
      ids(filterWorkspaceRows(many, { query: "work 49", open: true }, () => undefined)),
    ).toEqual(["ws:w490", "ws:w492", "ws:w494", "ws:w496", "ws:w498"]);
  });
});
