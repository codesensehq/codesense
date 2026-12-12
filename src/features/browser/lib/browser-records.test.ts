// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = new Map<string, Record<string, unknown>>();
let next = 0;

vi.mock("@/tauri/commands", () => ({
  recordsNativeCall: vi.fn(async (_org: string, op: string, args: Record<string, unknown>) => {
    const id = args.id as string;
    switch (op) {
      case "list": {
        const all = [...rows].map(([rid, fields]) => ({ id: rid, fields }));
        const [s, e] = args.window as [number, number];
        return { rows: all.slice(s, e), total: all.length };
      }
      case "create": {
        const rid = `r${next++}`;
        rows.set(rid, args.fields as Record<string, unknown>);
        return { id: rid };
      }
      case "setFields":
        rows.set(id, { ...rows.get(id), ...(args.fields as Record<string, unknown>) });
        return {};
      case "delete":
        rows.delete(id);
        return {};
    }
    throw new Error(op);
  }),
}));

import { useOrgStore } from "@/shared/stores/org-store";

import {
  clearBrowserHistory,
  createRecordsBookmarkStore,
  deleteHistory,
  fromHistoryRecord,
  listHistory,
} from "./browser-records";

beforeEach(() => {
  rows.clear();
  next = 0;
});

describe("the records-backed bookmark store", () => {
  it("adds a page once, by its address without the fragment, and hears each change", async () => {
    const store = createRecordsBookmarkStore("acme", () => 1000);
    const heard: number[] = [];
    store.subscribe((list) => heard.push(list.length));
    const first = await store.add({ url: "https://example.com/a#top", title: "A" });
    const again = await store.add({ url: "https://example.com/a", title: "A again" });
    expect(again.id).toBe(first.id);
    expect(rows.get(first.id)).toEqual({
      url: "https://example.com/a",
      title: "A",
      folder: null,
      created: 1000,
    });
    expect(await store.byUrl("https://example.com/a#other")).toMatchObject({ id: first.id });
    await store.update(first.id, { title: "Renamed" });
    expect((await store.list())[0]?.title).toBe("Renamed");
    await store.remove(first.id);
    expect(await store.list()).toEqual([]);
    expect(heard).toEqual([1, 1, 0]);
  });
});

describe("history", () => {
  it("reads entries newest first, skipping rows with no address", async () => {
    rows.set("h-1", {
      url: "https://a.example",
      title: "A",
      visitCount: 2,
      lastVisitedAt: 5,
      by: null,
    });
    rows.set("h-2", { url: "https://b.example", title: "B", visitedAt: 9, by: "scout" });
    rows.set("h-3", { title: "no url" });
    const history = await listHistory("acme");
    expect(history.map((e) => [e.id, e.lastVisitedAt, e.visitCount, e.by])).toEqual([
      ["h-2", 9, 1, "scout"],
      ["h-1", 5, 2, null],
    ]);
    expect(await deleteHistory("acme", ["h-1", "h-2"])).toBe(2);
    expect(await listHistory("acme")).toEqual([]);
  });

  it("clears the active org's history, all of it", async () => {
    rows.set("h-1", { url: "https://a.example", lastVisitedAt: 1 });
    rows.set("h-2", { url: "https://b.example", lastVisitedAt: 2 });
    useOrgStore.setState({ activeOrgSlug: "acme" });
    expect(await clearBrowserHistory()).toBe(2);
    expect(rows.size).toBe(0);
  });

  it("maps a bare row", () => {
    expect(fromHistoryRecord({ id: "x", fields: { url: "" } })).toBeNull();
  });
});
