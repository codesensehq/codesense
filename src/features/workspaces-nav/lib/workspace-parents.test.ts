// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { AgentActivityState } from "@/shared/lib/agent-activity";

import {
  ancestors,
  childrenOf,
  depth,
  descendants,
  dropPlacement,
  indentLevel,
  pruneParents,
  removeWorkspace,
  rollUp,
  sameParents,
  sanitizeDrillByRepo,
  sanitizeMigratedTeams,
  sanitizeParentsMigrated,
  sanitizeParentsByRepo,
  setParent,
  subtreeOf,
  topLevelOf,
  type ParentMap,
} from "./workspace-parents";

const known = new Set(["a", "b", "c", "d", "e", "f"]);
// a > b > c, a > d; e and f at the top level.
const tree: ParentMap = { b: "a", c: "b", d: "a" };

describe("workspace parents", () => {
  it("reads children, ancestors, descendants, depth and the top-level ancestor", () => {
    expect(childrenOf(tree, "a")).toEqual(["b", "d"]);
    expect(ancestors(tree, "c")).toEqual(["b", "a"]);
    expect(descendants(tree, "a").sort()).toEqual(["b", "c", "d"]);
    expect(depth(tree, "c")).toBe(2);
    expect(depth(tree, "e")).toBe(0);
    expect(topLevelOf(tree, "c")).toBe("a");
    expect(topLevelOf(tree, "e")).toBe("e");
  });

  it("stops indenting after four levels", () => {
    expect([0, 1, 4, 5, 9].map(indentLevel)).toEqual([0, 1, 4, 4, 4]);
  });

  it("ends a walk through a loop in the data", () => {
    const loop: ParentMap = { a: "b", b: "a" };
    expect(ancestors(loop, "a")).toEqual(["b"]);
    expect(descendants(loop, "a")).toEqual(["b"]);
  });

  describe("setParent", () => {
    it("nests and un-nests, leaving the input alone", () => {
      const nested = setParent(tree, "e", "c", known);
      expect(nested).toEqual({ ok: true, parents: { ...tree, e: "c" } });
      expect(tree).not.toHaveProperty("e");
      const top = setParent(tree, "c", null, known);
      expect(top.ok && top.parents).toEqual({ b: "a", d: "a" });
    });

    it("refuses itself, a descendant and unknown ids, each with a reason", () => {
      for (const [id, parent] of [
        ["a", "a"],
        ["a", "c"],
        ["a", "b"],
        ["a", "zz"],
        ["zz", "a"],
      ] as const) {
        const result = setParent(tree, id, parent, known);
        expect(result.ok).toBe(false);
        expect(!result.ok && result.reason.length).toBeGreaterThan(0);
      }
    });

    it("keeps the same map when nothing changes", () => {
      const same = setParent(tree, "b", "a", known);
      expect(same.ok && same.parents).toBe(tree);
      const top = setParent(tree, "e", null, known);
      expect(top.ok && top.parents).toBe(tree);
    });
  });

  describe("removeWorkspace", () => {
    it("moves the children up to the parent's parent", () => {
      expect(removeWorkspace(tree, "b")).toEqual({ c: "a", d: "a" });
    });

    it("moves the children of a top-level workspace to the top level", () => {
      expect(removeWorkspace(tree, "a")).toEqual({ c: "b" });
    });

    it("loses no other workspace", () => {
      const out = removeWorkspace(tree, "b");
      expect(Object.keys(out).sort()).toEqual(["c", "d"]);
    });
  });

  it("prunes placements that name workspaces that are gone", () => {
    expect(pruneParents(tree, new Set(["a", "c", "d"]))).toEqual({ c: "a", d: "a" });
  });

  describe("rollUp", () => {
    const states: Record<string, AgentActivityState> = { c: "running", d: "needs" };
    it("counts descendant workspaces and picks the most urgent activity, needs-you first", () => {
      expect(rollUp(tree, "a", (id) => states[id])).toEqual({ count: 3, state: "needs" });
      expect(rollUp(tree, "b", (id) => states[id])).toEqual({ count: 1, state: "running" });
    });

    it("has no state when nothing under it speaks, and counts none for a leaf", () => {
      expect(rollUp(tree, "a", () => undefined)).toEqual({ count: 3 });
      expect(rollUp(tree, "c", () => undefined)).toEqual({ count: 0 });
    });

    it("counts only workspaces the list holds", () => {
      expect(
        rollUp(
          tree,
          "a",
          () => undefined,
          (id) => id !== "c",
        ),
      ).toEqual({ count: 2 });
    });
  });
});

describe("saved placements", () => {
  it("keeps well-formed entries per repo and drops the rest", () => {
    expect(
      sanitizeParentsByRepo({
        "acme/ctx": { b: "a", c: "c", d: 4, "": "a" },
        empty: { x: "x" },
        junk: "no",
      }),
    ).toEqual({ "acme/ctx": { b: "a" } });
    expect(sanitizeParentsByRepo(undefined)).toEqual({});
    expect(
      sanitizeMigratedTeams({ "acme/ctx:one": true, "acme/ctx": true, "a:b": false, c: "yes" }),
    ).toEqual({ "acme/ctx:one": true });
    // The groups' flags keep an older version's whole-repo flag: it marks every team done.
    expect(
      sanitizeParentsMigrated({ "acme/ctx:one": true, "acme/ctx": true, "a:b": false, "": true }),
    ).toEqual({ "acme/ctx:one": true, "acme/ctx": true });
  });

  it("compares placements by entries", () => {
    expect(sameParents({ b: "a" }, { b: "a" })).toBe(true);
    expect(sameParents({ b: "a" }, { b: "c" })).toBe(false);
    expect(sameParents({ b: "a" }, {})).toBe(false);
  });
});

describe("dropping a workspace on a row", () => {
  it("nests it under the row when dropped into it, and beside the row otherwise", () => {
    expect(dropPlacement(tree, "e", "a", "into")).toEqual({ ok: true, parentId: "a" });
    expect(dropPlacement(tree, "e", "c", "before")).toEqual({ ok: true, parentId: "b" });
    expect(dropPlacement(tree, "c", "f", "after")).toEqual({ ok: true, parentId: null });
  });

  it("refuses itself, its descendants and a drop beside itself, with a reason", () => {
    expect(dropPlacement(tree, "a", "a", "into")).toMatchObject({ ok: false });
    expect(dropPlacement(tree, "a", "c", "into")).toMatchObject({ ok: false });
    expect(dropPlacement(tree, "a", "b", "before")).toMatchObject({ ok: false });
    expect(dropPlacement(tree, "a", "a", "after")).toMatchObject({ ok: false });
  });

  it("lists a subtree with its root first", () => {
    expect(subtreeOf(tree, "b")).toEqual(["b", "c"]);
    expect(subtreeOf(tree, "e")).toEqual(["e"]);
  });

  it("keeps a drill to non-empty ids per repo", () => {
    expect(sanitizeDrillByRepo({ "acme/ctx": "a", other: "", bad: 4 })).toEqual({
      "acme/ctx": "a",
    });
    expect(sanitizeDrillByRepo(null)).toEqual({});
  });
});
