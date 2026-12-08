// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { FlatNavItem } from "@/features/dashboard/lib/flatten-nav-tree";
import type { FileEntry } from "@/tauri/commands";

import type { ContextMembership } from "./agent-context-model";
import { teamRelResolver, withoutAgentContext } from "./nav-agent-context";

const ROOT = "/c";

function entry(rel: string, is_dir = false): FileEntry {
  const path = `${ROOT}/${rel}`;
  return { name: rel.split("/").pop()!, path, is_dir, extension: null } as FileEntry;
}
const dir = (rel: string, depth: number): FlatNavItem => ({
  type: "generic-dir",
  entry: entry(rel, true),
  depth,
  expanded: true,
});
const file = (rel: string, depth: number): FlatNavItem => ({
  type: "generic-file",
  entry: entry(rel),
  depth,
});

/** Membership from a table of states by content-relative path; anything else is out. */
const members =
  (states: Record<string, ContextMembership["state"]>) =>
  (rel: string): ContextMembership => ({ state: states[rel] ?? "out" });

const labels = (items: FlatNavItem[]) =>
  items.map((i) => (i.type === "generic-file" || i.type === "generic-dir" ? i.entry.name : i.type));

describe("withoutAgentContext", () => {
  const relOf = teamRelResolver(ROOT);

  it("drops a file in the set, and keeps one outside it", () => {
    const items = [file("CLAUDE.md", 0), file("notes.md", 0)];
    const kept = withoutAgentContext(items, {
      relOf,
      membership: members({ "CLAUDE.md": "in" }),
    });
    expect(labels(kept)).toEqual(["notes.md"]);
  });

  it("drops a folder with everything under it in the set, and the rows beneath it", () => {
    const items: FlatNavItem[] = [
      dir("skills", 0),
      { type: "generic-loading", depth: 1, parentPath: `${ROOT}/skills` },
      file("skills/a.md", 1),
      file("readme.md", 0),
    ];
    const kept = withoutAgentContext(items, {
      relOf,
      membership: members({ skills: "in", "skills/a.md": "in" }),
    });
    expect(labels(kept)).toEqual(["readme.md"]);
  });

  it("keeps a folder with only some of its files in the set, listing the rest", () => {
    const items = [dir(".claude", 0), file(".claude/settings.json", 1), file(".claude/a.md", 1)];
    const kept = withoutAgentContext(items, {
      relOf,
      membership: members({ ".claude": "partial", ".claude/a.md": "in" }),
    });
    expect(labels(kept)).toEqual([".claude", "settings.json"]);
  });

  it("keeps a row whose path has no content-relative path (another root)", () => {
    const outside = { ...file("x.md", 0), entry: { ...entry("x.md"), path: "/elsewhere/x.md" } };
    const kept = withoutAgentContext([outside as FlatNavItem], {
      relOf,
      membership: members({ "x.md": "in" }),
    });
    expect(kept).toHaveLength(1);
  });
});
