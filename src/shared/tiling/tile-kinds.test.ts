// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  globalOnlyReason,
  isFileAreaPageKey,
  checkTileOpen,
  LIVE_ELSEWHERE_REASON,
  PAGE_REF_REASON,
  pageTileKey,
  parseTileRef,
  TILE_KINDS,
  tileKeyOf,
  tileKindOf,
  tileRefOfKey,
  WORKSPACE_REF_REASON,
  type TerminalPlace,
  type TileOpenContext,
  type TileRef,
} from "./tile-kinds";

// One ref of every kind, a markdown and an HTML file among them.
const REFS: Record<string, TileRef> = {
  dashboard: { kind: "dashboard", ref: { scope: "team", org: "acme", team: "core", id: "board" } },
  "markdown file": { kind: "file", org: "acme", team: "core", path: "notes/plan.md" },
  "HTML file": { kind: "file", org: "acme", team: "core", path: "dashboards/status.html" },
  "file outside content": {
    kind: "path",
    org: "acme",
    team: "core",
    path: "/home/me/code/app/src/main.ts",
  },
  "app tile": { kind: "app", scope: "private", org: "acme", app: "gmail", tile: "inbox" },
  "story page": { kind: "story", storyId: "DEMO-63" },
  diff: { kind: "diff", worktree: { kind: "source", id: "wt-demo-63" } },
  notes: { kind: "notes" },
  inbox: { kind: "inbox", org: "acme" },
  agent: { kind: "agent", org: "acme", team: "team-2", name: "review.bot_1" },
  shell: { kind: "shell", tabId: "tab_7F3e" },
  party: { kind: "party", room: "story:DEMO-63" },
  browser: { kind: "browser", id: "k3x9q2" },
};

// Host tiles by what they already hold: agents only, content only, both, one shell.
const HOSTS: Record<string, string[]> = {
  "an agent tile": ["agent:acme:core/dev", "agent:acme:core/lead"],
  "a content tile": ["doc:acme:core/README.md", "story-page:DEMO-1"],
  "a mixed tile": ["agent:acme:core/dev", "dashboard:built-in:acme/inbox", "tab_shell1"],
  "a shell tile": ["tab_shell1"],
};

function context(host: string, tabs: string[], terminals: Record<string, TerminalPlace> = {}) {
  return {
    cell: host,
    cellHolding: (key: string) => (tabs.includes(key) ? host : null),
    terminalPlace: (key: string) => terminals[key] ?? null,
  } satisfies TileOpenContext;
}

describe("checkTileOpen: every kind is a tab in every tile", () => {
  const rows = Object.entries(HOSTS).flatMap(([host, tabs]) =>
    Object.entries(REFS).map(([kind, ref]) => ({ host, tabs, kind, ref })),
  );

  it.each(rows)("$kind opens in $host", ({ host, tabs, ref }) => {
    const check = checkTileOpen(ref, context(host, tabs));
    expect(check).toEqual({ status: "open", ref, key: tileKeyOf(ref), leavesCliWorkspace: false });
  });

  // A page opens from the app, never by ref (`page` below).
  it("covers every kind but a page", () => {
    expect(new Set(Object.values(REFS).map((ref) => ref.kind))).toEqual(
      new Set(TILE_KINDS.filter((kind) => kind !== "page")),
    );
  });
});

describe("checkTileOpen: the three refusals", () => {
  it("refuses a workspace ref with a reason", () => {
    const check = checkTileOpen({ kind: "workspace", id: "ws-1a2b3c" }, context("c1", []));
    expect(check).toEqual({ status: "refused", reason: WORKSPACE_REF_REASON });
  });

  it.each(["shell", "agent"])("refuses a %s live in another tile: one live copy", (kind) => {
    const ref = REFS[kind];
    const terminals = { [tileKeyOf(ref)]: { where: "tile", cell: "other-window-cell" } as const };
    const check = checkTileOpen(ref, context("c1", [], terminals));
    expect(check).toEqual({ status: "refused", reason: LIVE_ELSEWHERE_REASON });
  });

  it("focuses the tab already open instead of adding a duplicate", () => {
    const ref = REFS["markdown file"];
    const held = { cell: "c1", cellHolding: () => "c2", terminalPlace: () => null };
    expect(checkTileOpen(ref, held)).toEqual({ status: "focus", key: tileKeyOf(ref), cell: "c2" });
  });

  it("moves a CLI-workspace terminal into the tile, keeping the same key", () => {
    const ref = REFS.shell;
    const terminals = { tab_7F3e: { where: "cli-workspace" } as const };
    expect(checkTileOpen(ref, context("c1", [], terminals))).toEqual({
      status: "open",
      ref,
      key: "tab_7F3e",
      leavesCliWorkspace: true,
    });
  });

  it("holds no other refusal: the old cell-mixing texts are gone", () => {
    const texts = Object.entries(HOSTS).flatMap(([host, tabs]) =>
      Object.values(REFS).map((ref) => checkTileOpen(ref, context(host, tabs))),
    );
    expect(texts.filter((c) => c.status === "refused")).toEqual([]);
  });
});

describe("parseTileRef", () => {
  it.each(Object.values(REFS))("reads back $kind", (ref) => {
    expect(parseTileRef(JSON.parse(JSON.stringify(ref)))).toEqual({ ok: true, ref });
  });

  it.each([
    ["no object", null],
    ["an unknown kind", { kind: "view" }],
    ["a dashboard with no scope", { kind: "dashboard", ref: { org: "acme", id: "x" } }],
    [
      "a team dashboard with no team",
      { kind: "dashboard", ref: { scope: "team", org: "acme", id: "x" } },
    ],
    ["a file with no path", { kind: "file", org: "acme", team: "core" }],
    ["a file with no org", { kind: "file", team: "core", path: "notes/plan.md" }],
    ["a diff of an unknown worktree kind", { kind: "diff", worktree: { kind: "lead", id: "x" } }],
    ["an agent with no name", { kind: "agent", org: "acme", team: "core" }],
    ["an agent with no org", { kind: "agent", team: "core", name: "dev" }],
    ["a shell with no tab", { kind: "shell" }],
    // Parts the group store's leaf-id grammar refuses.
    [
      "a dashboard id that is not a pane id",
      { kind: "dashboard", ref: { scope: "built-in", org: "acme", id: "Board" } },
    ],
    ["an org that is only dots", { kind: "inbox", org: ".." }],
    ["an org of three parts", { kind: "inbox", org: "a/b/c" }],
    ["an upper-case team", { kind: "file", org: "acme", team: "Core", path: "a.md" }],
    ["a doc path that climbs", { kind: "file", org: "acme", team: "core", path: "../x.md" }],
    [
      "a doc path with an empty segment",
      { kind: "file", org: "acme", team: "core", path: "a//b.md" },
    ],
    ["a doc path with a drive", { kind: "file", org: "acme", team: "core", path: "C:/x.md" }],
    ["a doc path under home", { kind: "file", org: "acme", team: "core", path: "~/x.md" }],
    ["a story id with a slash", { kind: "story", storyId: "a/b" }],
    ["a worktree id with a space", { kind: "diff", worktree: { kind: "source", id: "a b" } }],
    ["a notes id that is only dots", { kind: "notes", id: "." }],
    ["an agent name with a slash", { kind: "agent", org: "acme", team: "core", name: "a/b" }],
    ["a shell tab id with a colon", { kind: "shell", tabId: "root:acme" }],
  ])("refuses %s", (_name, value) => {
    expect(parseTileRef(value)).toMatchObject({ ok: false });
  });

  it("drops a team on a built-in dashboard", () => {
    const value = {
      kind: "dashboard",
      ref: { scope: "built-in", org: "acme", team: "core", id: "x" },
    };
    expect(parseTileRef(value)).toEqual({
      ok: true,
      ref: { kind: "dashboard", ref: { scope: "built-in", org: "acme", id: "x" } },
    });
  });
});

describe("tileKeyOf and tileKindOf", () => {
  it.each(Object.values(REFS))("reads $kind back from its key", (ref) => {
    expect(tileKindOf(tileKeyOf(ref))).toBe(ref.kind);
  });

  it("keys a dashboard as the app's dashboard ref key", () => {
    expect(tileKeyOf(REFS.dashboard)).toBe("dashboard:team:acme:core/board");
    expect(
      tileKeyOf({ kind: "dashboard", ref: { scope: "built-in", org: "acme", id: "inbox" } }),
    ).toBe("dashboard:built-in:acme/inbox");
  });

  it("keys a file and an agent as the leaf-id grammar does", () => {
    expect(tileKeyOf(REFS["markdown file"])).toBe("doc:acme:core/notes/plan.md");
    expect(tileKeyOf(REFS.agent)).toBe("agent:acme:team-2/review.bot_1");
  });
});

describe("party", () => {
  it.each(["story:DEMO-63", "remote:ws-1a2b3c", "ws:bug-hunt", "generic:/home/me/a:b"])(
    "keys room %s as party:<room>, the rest after the first colon verbatim",
    (room) => {
      const key = tileKeyOf({ kind: "party", room });
      expect(key).toBe(`party:${room}`);
      expect(tileRefOfKey(key)).toEqual({ kind: "party", room });
    },
  );

  it.each(["", "DEMO-63", "story:a/b", "ws:Bug", "root:acme/app", "generic:rel/dir"])(
    "refuses room %j",
    (room) => {
      expect(parseTileRef({ kind: "party", room }).ok).toBe(false);
    },
  );
});

describe("page", () => {
  const diffPath = `virtual://source-diff/${encodeURIComponent(
    JSON.stringify({ repo: "acme/app", path: "src/main.ts" }),
  )}`;
  // The virtual paths the app opens, and the key each one is held by.
  it.each([
    ["virtual://settings", "page:settings"],
    ["virtual://manage-teams", "page:manage-teams"],
    ["virtual://routines?agent=acme/infra/barb", "page:routines/%3Fagent%3Dacme/infra/barb"],
    [
      "virtual://inbox-message/acme/mail/7/Ada%20Lovelace",
      "page:inbox-message/acme/mail/7/Ada%2520Lovelace",
    ],
    [
      "virtual://machine-file/devbox-01/home/dev/src/server.rs",
      "page:machine-file/devbox-01/home/dev/src/server.rs",
    ],
    [
      diffPath,
      `page:source-diff/${diffPath.slice("virtual://source-diff/".length).replaceAll("%", "%25")}`,
    ],
  ])("keys %s and reads it back exactly", (path, key) => {
    expect(pageTileKey(path)).toBe(key);
    expect(tileRefOfKey(key)).toEqual({ kind: "page", path });
    expect(tileKindOf(key)).toBe("page");
    expect(tileKeyOf({ kind: "page", path })).toBe(key);
  });

  it.each([
    ["no virtual path", "/home/me/notes.md"],
    ["no name", "virtual://"],
    ["an upper-case name", "virtual://Settings"],
    ["a name over 64 characters", `virtual://${"a".repeat(65)}`],
    ["a name run on with a character no name holds", "virtual://git_sync"],
    ["a trailing slash", "virtual://settings/"],
    ["an empty segment", "virtual://a/b//c"],
    ["a . segment", "virtual://a/./b"],
    ["a .. segment", "virtual://a/b/../c"],
    // `virtual://a?x` is keyed `page:a/%3Fx`, so this path has no key of its own.
    ["a rest that starts with ? after its slash", "virtual://a/?x"],
    ["a control character", "virtual://a/b\u0001"],
    ["a rest over 1024 characters once encoded", `virtual://a/${" ".repeat(342)}`],
  ])("refuses to key %s", (_name, path) => {
    expect(pageTileKey(path)).toBeNull();
  });

  it.each([
    "page:",
    "page:Settings",
    "page:a/",
    "page:/a",
    "page:a/%",
    "page:a/%2",
    "page:a/%zz",
    "page:a/%2f",
    "page:a/%41",
    "page:a/%2F",
    "page:a/b?c",
    "page:a/../b",
    "page:a/%01",
    "page:a/%FF",
    `page:a/${"b".repeat(1025)}`,
  ])("reads no page from %s", (key) => {
    expect(tileRefOfKey(key)).toBeNull();
  });

  it("refuses a page ref, from an agent or a drop, with its reason", () => {
    const ref = { kind: "page", path: "virtual://settings" };
    expect(parseTileRef(ref)).toEqual({ ok: false, reason: PAGE_REF_REASON });
    expect(checkTileOpen(ref, context("c1", []))).toEqual({
      status: "refused",
      reason: PAGE_REF_REASON,
    });
  });
});

describe("tileRefOfKey", () => {
  it.each(Object.values(REFS))("reads back $kind from its key", (ref) => {
    const key = tileKeyOf(ref);
    expect(tileKeyOf(tileRefOfKey(key)!)).toBe(key);
  });

  it.each([
    "generic:/Users/me/src",
    "root:acme/app",
    "story:DEMO-63",
    "integration:epic-1:acme/app",
    "doc:acme:core/../x.md",
    "doc:core/notes/plan.md",
    "dashboard:team:acme/board",
    "dashboard:built-in:acme/Board",
    "diff:lead:x",
    "notes:",
    "agent:acme:core/a/b",
    "view:x",
  ])("names no tab kind for %s", (key) => {
    expect(tileRefOfKey(key)).toBeNull();
    expect(tileKindOf(key)).toBeNull();
  });
});

describe("tile keys and the leaf-id grammar", () => {
  const rows: { leaf: string; layer: string; valid: boolean }[] = JSON.parse(
    readFileSync("tests/fixtures/leaf-keys.json", "utf8"),
  ).refs;
  const validIn = (leaf: string, layer: string) =>
    rows.some((r) => r.leaf === leaf && r.layer === layer && r.valid);

  // The store checks every saved tab with the Rust grammar, which reads the same fixture.
  it.each(Object.entries(REFS).filter(([, ref]) => ref.kind !== "shell"))(
    "the %s key is one the store keeps",
    (_, ref) => {
      expect(validIn(tileKeyOf(ref), "private"), tileKeyOf(ref)).toBe(true);
    },
  );

  it("keeps a worktree's diff, a scratch note, a chat room and an outside file out of a shared layer", () => {
    for (const ref of [
      REFS.diff,
      REFS.notes,
      REFS.party,
      REFS["file outside content"],
      REFS["app tile"],
    ])
      expect(validIn(tileKeyOf(ref), "shared")).toBe(false);
    for (const ref of [REFS["story page"], REFS.inbox, REFS.dashboard])
      expect(validIn(tileKeyOf(ref), "shared")).toBe(true);
  });

  it("keeps a page in the private layer", () => {
    const key = pageTileKey("virtual://settings")!;
    expect(validIn(key, "private")).toBe(true);
    expect(rows.some((r) => r.leaf === key && r.layer === "shared" && !r.valid)).toBe(true);
  });

  // A workspace's prefixed id is valid in a group file but is not a tab kind.
  const WORKSPACE_PREFIXES = ["generic:", "root:", "story:", "ws:", "integration:"];
  const isWorkspaceKey = (leaf: string) => WORKSPACE_PREFIXES.some((p) => leaf.startsWith(p));

  // Every private-layer row, and every row valid in a shared layer, is valid in the private
  // layer exactly when it is valid there; a row refused only in a shared layer says nothing.
  const judged = rows.filter((r) => r.layer === "private" || r.valid);
  it.each(judged.filter((r) => !isWorkspaceKey(r.leaf)))(
    "reads $leaf as the store does ($layer, valid: $valid)",
    ({ leaf, valid }) => {
      expect(tileRefOfKey(leaf) !== null).toBe(valid);
    },
  );

  it.each(judged.filter((r) => isWorkspaceKey(r.leaf)))(
    "names no tab kind for $leaf",
    ({ leaf }) => {
      expect(tileRefOfKey(leaf)).toBeNull();
    },
  );
});

describe("a file outside its team's content", () => {
  const ref = REFS["file outside content"];

  it("is keyed by its absolute path and reads back as itself", () => {
    const key = tileKeyOf(ref);
    expect(key).toBe("docpath:acme:core//home/me/code/app/src/main.ts");
    expect(tileRefOfKey(key)).toEqual(ref);
    expect(tileKindOf(key)).toBe("path");
  });

  it.each(["code/app/main.ts", "/home/me/../secret.md", "/home/./me.md", ""])(
    "refuses the path %j",
    (path) => {
      expect(parseTileRef({ ...ref, path }).ok).toBe(false);
    },
  );
});

describe("the pages that open in the file area", () => {
  it("are Agents, Settings and machine settings, with or without an argument", () => {
    for (const key of ["page:agents", "page:agents/scout", "page:settings", "page:machines"])
      expect(isFileAreaPageKey(key), key).toBe(true);
    for (const key of ["page:scratch", "page:workspaces", "inbox:acme", "page:"])
      expect(isFileAreaPageKey(key), key).toBe(false);
  });

  it("mark Settings and machine settings as global-only, with the reason", () => {
    expect(globalOnlyReason("page:settings")).toBe(
      "Settings apply to the whole app, so they open here only.",
    );
    expect(globalOnlyReason("page:machines")).toBe(
      "Machine settings apply to this machine, so they open here only.",
    );
    expect(globalOnlyReason("page:agents")).toBeNull();
    expect(globalOnlyReason("doc:acme:core/a.md")).toBeNull();
  });
});
