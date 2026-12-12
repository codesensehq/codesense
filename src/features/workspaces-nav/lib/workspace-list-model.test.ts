// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { NamedWorkspaceRow } from "@/shared/stores/named-workspaces";
import type { Workspace } from "@/shared/stores/viewer-store";

import {
  buildWorkspaceList,
  folderOf,
  matchesWorkspace,
  moveTargetsOf,
  openWorkspaceInput,
  parseWorkspaceQuery,
  sortSaved,
  whenText,
  type WorkspaceNode,
} from "./workspace-list-model";

const row = (over: Partial<NamedWorkspaceRow> & { id: string }): NamedWorkspaceRow => ({
  name: over.id,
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
) => buildWorkspaceList({ named, openWorkspaces: [], query: "", sort: "recent", ...more });
/** The rows of the closed top-level nodes. */
const rowsOf = (nodes: readonly WorkspaceNode[]) => nodes.map((n) => n.row);

describe("buildWorkspaceList", () => {
  it("puts open rows first in the strip's order, then saved rows by last use", () => {
    const model = build(
      [
        row({ id: "a", lastOpenedAtMs: 1 }),
        row({ id: "b", lastOpenedAtMs: 3 }),
        row({ id: "c", open: true }),
        row({ id: "d", open: true }),
      ],
      {
        openWorkspaces: [
          { id: "story-1", name: "Story" },
          { id: "c", name: "c" },
        ],
      },
    );
    expect(model.open.map((r) => r.id)).toEqual(["story-1", "c", "d"]);
    expect(model.open[0]).toMatchObject({ named: false });
    expect(model.savedRoots.map((n) => n.row.id)).toEqual(["b", "a"]);
  });

  it("lists a closed workspace with no saved flag", () => {
    expect(build([row({ id: "x" })]).savedRoots.map((n) => n.row.id)).toEqual(["x"]);
  });

  describe("nested workspaces", () => {
    const rows = [
      row({ id: "a", name: "Checkout", lastOpenedAtMs: 1 }),
      row({ id: "b", name: "Payments", lastOpenedAtMs: 5 }),
      row({ id: "c", name: "Card form", lastOpenedAtMs: 9 }),
      row({ id: "d", name: "Solo", lastOpenedAtMs: 3 }),
    ];
    const parents = { b: "a", c: "b" };
    const shape = (nodes: ReturnType<typeof build>["roots"]): unknown[] =>
      nodes.map((n) => (n.children.length ? [n.row.id, shape(n.children)] : n.row.id));

    it("nests rows under their parents, top-level ones sorted by the sort", () => {
      expect(shape(build(rows, { parents }).roots)).toEqual(["d", ["a", [["b", ["c"]]]]]);
      expect(shape(build(rows, { parents, sort: "name" }).roots)).toEqual([
        ["a", [["b", ["c"]]]],
        "d",
      ]);
      expect(build(rows, { parents }).savedRoots.map((n) => n.row.id)).toEqual(["d", "a"]);
    });

    it("sorts children by last use, or by name for Name", () => {
      const kids = [
        row({ id: "p", name: "P" }),
        row({ id: "x", name: "Zed", lastOpenedAtMs: 9 }),
        row({ id: "y", name: "Abe", lastOpenedAtMs: 1 }),
      ];
      const nested = { x: "p", y: "p" };
      expect(shape(build(kids, { parents: nested }).roots)).toEqual([["p", ["x", "y"]]]);
      expect(shape(build(kids, { parents: nested, sort: "name" }).roots)).toEqual([
        ["p", ["y", "x"]],
      ]);
    });

    it("keeps Recent flat and tells each nested row its parents", () => {
      const model = build(rows, { parents });
      expect(model.flat.map((r) => r.id)).toEqual(["c", "b", "d", "a"]);
      expect(model.flat.map((r) => r.path)).toEqual([
        "Checkout › Payments",
        "Checkout",
        undefined,
        undefined,
      ]);
    });

    it("shows a match under its parents and opens them", () => {
      const model = build(rows, { parents, query: "card" });
      expect(shape(model.roots)).toEqual([["a", [["b", ["c"]]]]]);
      expect([...model.forcedOpen].sort()).toEqual(["a", "b"]);
      expect(model.noMatch).toBe(false);
    });

    it("nests a closed row under an open parent, and an open one under a closed parent", () => {
      const model = build(
        [row({ id: "a", open: true }), row({ id: "b" }), row({ id: "c", open: true })],
        {
          parents: { b: "a", c: "b" },
          openWorkspaces: [
            { id: "a", name: "a" },
            { id: "c", name: "c" },
          ],
        },
      );
      expect(model.open.map((r) => r.id)).toEqual(["a"]);
      expect(shape(model.openRoots)).toEqual([["a", [["b", ["c"]]]]]);
      expect(model.savedRoots).toEqual([]);
    });

    it("lists a row whose parent isn't in the list, or runs in a loop, at the top level", () => {
      expect(shape(build(rows, { parents: { b: "gone" } }).roots).flat()).toContain("b");
      const loop = build(rows, { parents: { a: "b", b: "a" } });
      expect(loop.roots.map((n) => n.row.id).sort()).toEqual(["a", "b", "c", "d"]);
    });

    it("leaves an unnested list as it was", () => {
      const model = build(rows);
      expect(model.roots.every((n) => n.children.length === 0)).toBe(true);
      expect(model.flat.every((r) => r.path === undefined)).toBe(true);
    });
  });

  it("searches names, story ids and story titles, and says when nothing matches", () => {
    const named = [row({ id: "a", name: "Billing" }), row({ id: "b", storyId: "PAY-7" })];
    const openWorkspaces = [{ id: "s", name: "Story", storyTitle: "Refund flow" }];
    expect(build(named, { query: "bill" }).savedRoots.map((n) => n.row.id)).toEqual(["a"]);
    expect(build(named, { query: "pay-7" }).savedRoots.map((n) => n.row.id)).toEqual(["b"]);
    expect(build(named, { query: "refund", openWorkspaces }).open.map((r) => r.id)).toEqual(["s"]);
    const none = build(named, { query: "zzz", openWorkspaces });
    expect(none.noMatch).toBe(true);
    expect(build([], {}).noMatch).toBe(false);
  });

  it("credits an agent on a row it made until someone opens it", () => {
    const by = { agentSession: "s1" };
    const model = build([
      row({ id: "a", createdBy: by }),
      row({ id: "b", createdBy: by, open: true }),
      row({ id: "d", createdBy: by, open: true }),
      row({ id: "c" }),
    ]);
    expect(rowsOf(model.savedRoots).find((r) => r.id === "a")?.madeBy).toBe("s1");
    expect(model.open.find((r) => r.id === "b")?.madeBy).toBeUndefined();
    expect(model.open.find((r) => r.id === "d")?.madeBy).toBeUndefined();
    expect(rowsOf(model.savedRoots).find((r) => r.id === "c")?.madeBy).toBeUndefined();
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
    const all = [...model.open, ...rowsOf(model.savedRoots)];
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
    expect(rowsOf(build(named, { query: "content" }).savedRoots).map((r) => r.suffix)).toEqual([
      "x",
      "y",
    ]);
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
      return [...m.open, ...rowsOf(m.savedRoots)].map((r) => r.id);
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
    expect(open.savedRoots.map((n) => n.row.id)).toEqual(["new", "old"]);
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

describe("moveTargetsOf", () => {
  const rows = [
    row({ id: "a", name: "Checkout", lastOpenedAtMs: 1 }),
    row({ id: "b", name: "Payments", lastOpenedAtMs: 5 }),
    row({ id: "c", name: "Card form", lastOpenedAtMs: 9 }),
    row({ id: "d", name: "Solo", lastOpenedAtMs: 3 }),
  ];
  const tree = buildWorkspaceList({
    named: rows,
    openWorkspaces: [],
    parents: { b: "a", c: "b" },
    query: "zzz",
    sort: "recent",
  }).moveTree;

  it("lists every workspace as a tree even while the list is searched", () => {
    expect(moveTargetsOf(tree, "none").map((t) => [t.id, t.depth])).toEqual([
      ["d", 0],
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
  });

  it("leaves out the workspace and everything under it", () => {
    expect(moveTargetsOf(tree, "b").map((t) => t.id)).toEqual(["d", "a"]);
    expect(moveTargetsOf(tree, "a").map((t) => t.id)).toEqual(["d"]);
  });

  it("searches names and keeps the parents of a match", () => {
    expect(moveTargetsOf(tree, "d", "card").map((t) => t.id)).toEqual(["a", "b", "c"]);
  });
});

describe("a context-repo worktree's name", () => {
  const ctx = (name: string, over: Partial<Workspace> = {}): Workspace =>
    ({
      id: `cw_${name}`,
      kind: "context",
      cwd: `/u/context-worktrees/acme/widgets/lakeside/${name}/lakeside/content`,
      status: "ready",
      ...over,
    }) as Workspace;

  it("is its worktree's name, not the `content` folder every one of them ends in", () => {
    const rows = ["sv-1-ctx", "sv-2-ctx"].map((n) =>
      openWorkspaceInput(ctx(n, { contextWorktreeName: n })),
    );
    expect(rows.map((r) => r.name)).toEqual(["sv-1-ctx", "sv-2-ctx"]);
    const model = build([], { openWorkspaces: rows });
    expect(model.flat.map((r) => [r.name, r.suffix])).toEqual([
      ["sv-1-ctx", undefined],
      ["sv-2-ctx", undefined],
    ]);
  });

  it("falls back to its branch's last part, then to the worktree's folder", () => {
    expect(
      openWorkspaceInput(ctx("a-ctx", { contextWorktreeBranch: "cs/lakeside/b-ctx" })).name,
    ).toBe("b-ctx");
    expect(openWorkspaceInput(ctx("c-ctx")).name).toBe("c-ctx");
  });

  it("leaves other workspaces named by their folder", () => {
    const generic = { id: "generic:/x/site", kind: "generic", cwd: "/x/site" } as Workspace;
    expect(openWorkspaceInput(generic).name).toBe("site");
  });
});
