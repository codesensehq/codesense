// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { NamedWorkspaceRow } from "@/shared/stores/named-workspaces";

import {
  buildWorkspaceList,
  matchesWorkspace,
  parseWorkspaceQuery,
  sortSaved,
  whenText,
} from "./workspace-list-model";

const row = (over: Partial<NamedWorkspaceRow> & { id: string }): NamedWorkspaceRow => ({
  name: over.id,
  saved: true,
  open: false,
  createdBy: "person",
  lastOpenedAtMs: 0,
  agents: [],
  ...over,
});

const build = (
  named: NamedWorkspaceRow[],
  more: Partial<Parameters<typeof buildWorkspaceList>[0]> = {},
) =>
  buildWorkspaceList({ named, openWorkspaces: [], groups: [], query: "", sort: "recent", ...more });

describe("buildWorkspaceList", () => {
  it("puts open rows first in the strip's order, then saved rows by last use", () => {
    const model = build(
      [
        row({ id: "a", lastOpenedAtMs: 1 }),
        row({ id: "b", lastOpenedAtMs: 3 }),
        row({ id: "c", open: true }),
        row({ id: "d", open: true, saved: false }),
      ],
      {
        openWorkspaces: [
          { id: "story-1", name: "Story" },
          { id: "c", name: "c" },
        ],
      },
    );
    expect(model.open.map((r) => r.id)).toEqual(["story-1", "c", "d"]);
    expect(model.open[0]).toMatchObject({ named: false, saved: true });
    expect(model.saved.map((r) => r.id)).toEqual(["b", "a"]);
    expect(model.savedTotal).toBe(2);
  });

  it("leaves unsaved closed rows out", () => {
    expect(build([row({ id: "x", saved: false })]).saved).toEqual([]);
  });

  it("shows grouped saved rows under their group, once", () => {
    const model = build([row({ id: "a" }), row({ id: "b" }), row({ id: "c" })], {
      groups: [
        { id: "g1", name: "One", workspaceIds: ["a"] },
        { id: "g2", name: "Two", workspaceIds: ["a", "b"] },
        { id: "g3", name: "Empty", workspaceIds: [] },
      ],
      sort: "name",
    });
    expect(model.groups.map((g) => [g.id, g.index, g.rows.map((r) => r.id)])).toEqual([
      ["g1", 0, ["a"]],
      ["g2", 1, ["b"]],
    ]);
    expect(model.saved.map((r) => r.id)).toEqual(["c"]);
  });

  it("searches names, story ids and story titles, and says when nothing matches", () => {
    const named = [row({ id: "a", name: "Billing" }), row({ id: "b", storyId: "PAY-7" })];
    const openWorkspaces = [{ id: "s", name: "Story", storyTitle: "Refund flow" }];
    expect(build(named, { query: "bill" }).saved.map((r) => r.id)).toEqual(["a"]);
    expect(build(named, { query: "pay-7" }).saved.map((r) => r.id)).toEqual(["b"]);
    expect(build(named, { query: "refund", openWorkspaces }).open.map((r) => r.id)).toEqual(["s"]);
    const none = build(named, { query: "zzz", openWorkspaces });
    expect(none.noMatch).toBe(true);
    expect(none.savedTotal).toBe(2);
    expect(build([], {}).noMatch).toBe(false);
  });

  it("credits an agent on a row it made until someone saves and opens it", () => {
    const by = { agentSession: "s1" };
    const model = build([
      row({ id: "a", createdBy: by }),
      row({ id: "b", createdBy: by, open: true }),
      row({ id: "d", createdBy: by, open: true, saved: false }),
      row({ id: "c" }),
    ]);
    expect(model.saved.find((r) => r.id === "a")?.madeBy).toBe("s1");
    expect(model.open.find((r) => r.id === "b")?.madeBy).toBeUndefined();
    expect(model.open.find((r) => r.id === "d")?.madeBy).toBe("s1");
    expect(model.saved.find((r) => r.id === "c")?.madeBy).toBeUndefined();
  });
});

describe("search tokens", () => {
  it("splits free text from agent: and kind:", () => {
    expect(parseWorkspaceQuery("  Pay  agent:Ada kind:story ")).toEqual({
      text: "pay",
      agent: "ada",
      kind: "story",
    });
  });

  it("filters by the agents running in a workspace and by kind", () => {
    const named = [row({ id: "a", name: "Alpha" }), row({ id: "b", name: "Beta" })];
    const openWorkspaces = [
      { id: "s", name: "Story", storyId: "PAY-7" },
      { id: "t", name: "scratch dir" },
    ];
    const agentNames = new Map([
      ["b", ["Ada"]],
      ["s", ["Grace"]],
    ]);
    const ids = (query: string) => {
      const m = build(named, { query, openWorkspaces, agentNames });
      return [...m.open, ...m.saved].map((r) => r.id);
    };
    expect(ids("agent:ada")).toEqual(["b"]);
    expect(ids("agent:grace pay")).toEqual(["s"]);
    expect(ids("kind:story")).toEqual(["s"]);
    expect(ids("kind:scr")).toEqual(["t"]);
    expect(ids("kind:named")).toEqual(["a", "b"]);
  });
});

describe("matchesWorkspace and sortSaved", () => {
  it("matches everything on an empty query", () => {
    expect(matchesWorkspace({ name: "x" }, "  ")).toBe(true);
  });

  it("sorts by name, ignoring case", () => {
    const rows = [row({ id: "b", name: "beta" }), row({ id: "a", name: "Alpha" })].map((n) => ({
      ...n,
      named: true,
      kind: "named" as const,
    }));
    expect(sortSaved(rows, "name").map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("whenText", () => {
  const now = new Date(2026, 11, 2, 15).getTime();
  it("says today, yesterday, a weekday, then a date", () => {
    expect(whenText(new Date(2026, 11, 2, 1).getTime(), now)).toBe("today");
    expect(whenText(new Date(2026, 11, 1, 23).getTime(), now)).toBe("yesterday");
    expect(whenText(new Date(2026, 10, 28).getTime(), now)).toBe(
      new Date(2026, 10, 28).toLocaleDateString(undefined, { weekday: "short" }),
    );
    expect(whenText(new Date(2026, 10, 1).getTime(), now)).toBe(
      new Date(2026, 10, 1).toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    );
  });
});
