// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { NamedWorkspaceRow } from "@/shared/stores/named-workspaces";

import {
  buildWorkspaceList,
  folderOf,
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
  lastUsedAtMs: over.lastOpenedAtMs ?? 0,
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

describe("duplicate names", () => {
  it("adds the folder to each row of a shared name, open and closed alike", () => {
    const model = build(
      [
        row({ id: "a", name: "content", cwd: "/code/site-ctx/content" }),
        row({ id: "b", name: "content", cwd: "/code/docs-main/content", open: true }),
        row({ id: "c", name: "design", cwd: "/code/other/design" }),
      ],
      {
        openWorkspaces: [{ id: "d", name: "content", cwd: "/code/design-scratch/content" }],
      },
    );
    const all = [...model.open, ...model.saved];
    const suffix = (id: string) => all.find((r) => r.id === id)?.suffix;
    expect(suffix("a")).toBe("site-ctx");
    expect(suffix("b")).toBe("docs-main");
    expect(suffix("d")).toBe("design-scratch");
    expect(suffix("c")).toBeUndefined();
  });

  it("keeps the suffix while a search narrows the list", () => {
    const named = [
      row({ id: "a", name: "content", cwd: "/code/x/content" }),
      row({ id: "b", name: "content", cwd: "/code/y/content" }),
    ];
    expect(build(named, { query: "content" }).saved.map((r) => r.suffix)).toEqual(["x", "y"]);
    expect(build(named, { query: "agent:none" }).noMatch).toBe(true);
  });

  it("names the folder that holds the workspace's", () => {
    expect(folderOf("/code/site-ctx/content")).toBe("site-ctx");
    expect(folderOf(undefined)).toBeUndefined();
  });
});

describe("an empty list", () => {
  it("has no rows to show, and a list with rows does", () => {
    expect(build([]).flat).toEqual([]);
    expect(build([row({ id: "a" })]).flat).toHaveLength(1);
    expect(build([row({ id: "a", open: true })]).flat).toHaveLength(1);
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

describe("Recent order", () => {
  const rows = () => [
    row({ id: "old", lastUsedAtMs: 10 }),
    row({ id: "open-old", open: true, lastUsedAtMs: 20 }),
    row({ id: "new", lastUsedAtMs: 30 }),
  ];

  it("sorts open and saved rows together, newest first", () => {
    const model = build(rows(), {
      openWorkspaces: [{ id: "story-1", name: "Story" }],
      usedAt: new Map([["story-1", 25]]),
    });
    expect(model.flat.map((r) => r.id)).toEqual(["new", "story-1", "open-old", "old"]);
  });

  it("moves a workspace to the top once its stamp is the newest", () => {
    const stamped = rows().map((r) => (r.id === "old" ? { ...r, lastUsedAtMs: 99 } : r));
    expect(build(stamped).flat[0].id).toBe("old");
  });

  it("holds the order of the frozen stamps while the list is hovered", () => {
    const frozen = new Map(rows().map((r) => [r.id, r.lastUsedAtMs]));
    const stamped = rows().map((r) => (r.id === "old" ? { ...r, lastUsedAtMs: 99 } : r));
    expect(build(stamped, { frozen }).flat.map((r) => r.id)).toEqual(["new", "open-old", "old"]);
    expect(build(stamped, { frozen: null }).flat.map((r) => r.id)).toEqual([
      "old",
      "new",
      "open-old",
    ]);
  });

  it("sorts by name for Name and keeps Open first's sections", () => {
    expect(build(rows(), { sort: "name" }).flat.map((r) => r.id)).toEqual([
      "new",
      "old",
      "open-old",
    ]);
    const open = build(rows(), { sort: "open" });
    expect(open.open.map((r) => r.id)).toEqual(["open-old"]);
    expect(open.saved.map((r) => r.id)).toEqual(["new", "old"]);
  });

  it("finds a workspace by one of its tiles", () => {
    const model = build(rows(), { query: "notes", tileNames: new Map([["old", ["Notes"]]]) });
    expect(model.flat.map((r) => r.id)).toEqual(["old"]);
  });
});

describe("whenText", () => {
  const now = new Date(2026, 11, 2, 15).getTime();
  it("says today, yesterday, a weekday, then a date", () => {
    expect(whenText(now - 20_000, now)).toBe("now");
    expect(whenText(now - 4 * 60_000, now)).toBe("4m");
    expect(whenText(new Date(2026, 11, 2, 11).getTime(), now)).toBe("4h");
    expect(whenText(new Date(2026, 11, 1, 23).getTime(), now)).toBe("yesterday");
    expect(whenText(new Date(2026, 10, 28).getTime(), now)).toBe(
      new Date(2026, 10, 28).toLocaleDateString(undefined, { weekday: "short" }),
    );
    expect(whenText(new Date(2026, 10, 1).getTime(), now)).toBe(
      new Date(2026, 10, 1).toLocaleDateString(undefined, { day: "numeric", month: "short" }),
    );
  });
});
