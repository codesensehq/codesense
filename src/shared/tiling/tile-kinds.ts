// SPDX-License-Identifier: MIT
/**
 * The kinds of tile a tab can hold, the ref that names each one, the tile key a ref is held by,
 * and the one check of opening a ref as a tab.
 *
 * Every kind is a tab in any tile: a tile is a tab group and its bar never nests. Opening is
 * refused only for a `{kind:"workspace"}` ref (a workspace is shown, never placed), and for a
 * terminal that is live in another tile (one live copy). A ref already open focuses its tab
 * instead of adding a second. A terminal in the CLI workspace may move into a tile: it leaves
 * the CLI workspace and keeps its PTY.
 *
 * Every part of a ref is held to the group store's leaf-id grammar (`tile-ref-grammar.ts`), so a
 * ref that opens here is one the store keeps.
 *
 * Pure and kind-agnostic about bodies: a key names a tile, and the window decides what renders it.
 */
import {
  isAbsoluteFilePath,
  isDocPath,
  isLocalId,
  isPageArg,
  isPageName,
  isPaneId,
  isRepoSlug,
  isRoomId,
  isSegment,
  pageArgOf,
  pageArgText,
} from "./tile-ref-grammar";

export type TileKind =
  | "dashboard"
  | "file"
  | "path"
  | "app"
  | "story"
  | "diff"
  | "notes"
  | "inbox"
  | "agent"
  | "shell"
  | "party"
  | "page"
  | "browser";

/** A dashboard's identity, as the app's `DashboardRef` names it. */
interface DashboardTileRef {
  scope: "built-in" | "team" | "private";
  org: string;
  team?: string;
  id: string;
}

/** An app's tile: `apps/<app>/tiles/<tile>.html` in the person's Private content of `org`, or in
 *  a team's content. The one identity of that tile, however its file was opened. */
export interface AppTileRef {
  kind: "app";
  scope: "private" | "team";
  org: string;
  team?: string;
  app: string;
  tile: string;
}

export type TileRef =
  | { kind: "dashboard"; ref: DashboardTileRef }
  | AppTileRef
  | { kind: "file"; org: string; team: string; path: string }
  /** A file outside its team's content (a source repo's or a worktree's), by its absolute path,
   *  opened from `team`: machine-local, so it stays in the private layer. */
  | { kind: "path"; org: string; team: string; path: string }
  | { kind: "story"; storyId: string }
  | { kind: "diff"; worktree: { kind: "context" | "source"; id: string } }
  | { kind: "notes"; id?: string }
  | { kind: "inbox"; org: string }
  | { kind: "agent"; org: string; team: string; name: string }
  | { kind: "shell"; tabId: string }
  /** A workspace's chat room, by its room id (`story:…`, `remote:…` or `generic:…`). */
  | { kind: "party"; room: string }
  /** A page the app draws, by its virtual path (`virtual://<name>…`): machine-local. Opened
   *  only by the app, never by ref (`PAGE_REF_REASON`). */
  | { kind: "page"; path: string }
  /** A Browser tab (D65): a web page drawn by the browser engine, by a local id. Machine-local. */
  | { kind: "browser"; id: string };

export const TILE_KINDS: readonly TileKind[] = [
  "dashboard",
  "file",
  "path",
  "app",
  "story",
  "diff",
  "notes",
  "inbox",
  "agent",
  "shell",
  "party",
  "page",
  "browser",
];

/** Why a workspace ref is refused. */
export const WORKSPACE_REF_REASON =
  "A workspace is not a tile. Show it with group_show or open_workspace.";
/** Why a second live copy of a terminal is refused. */
export const LIVE_ELSEWHERE_REASON = "This terminal is already open in another tile.";
/** Why a page ref is refused: a page opens from the app, not from an agent or a drop. */
export const PAGE_REF_REASON =
  "A page opens from the app's own menus, not by ref. Open it from CodeSense.";

const NOTES_DEFAULT = "scratch";

/** The key a ref is held by in a tile's tabs. A file or agent key names its org: two orgs can
 *  each hold a team of one name, and their files and agents are not one tab. */
export function tileKeyOf(ref: TileRef): string {
  switch (ref.kind) {
    case "dashboard": {
      const { scope, org, team, id } = ref.ref;
      return `dashboard:${scope}:${org}${scope === "team" ? `:${team}` : ""}/${id}`;
    }
    case "file":
      return `doc:${ref.org}:${ref.team}/${ref.path}`;
    case "path":
      return `docpath:${ref.org}:${ref.team}/${ref.path}`;
    case "app":
      return `app:${ref.scope}:${ref.org}${ref.scope === "team" ? `:${ref.team}` : ""}/${ref.app}/${ref.tile}`;
    case "story":
      return `story-page:${ref.storyId}`;
    case "diff":
      return `diff:${ref.worktree.kind}:${ref.worktree.id}`;
    case "notes":
      return `notes:${ref.id ?? NOTES_DEFAULT}`;
    case "inbox":
      return `inbox:${ref.org}`;
    case "agent":
      return `agent:${ref.org}:${ref.team}/${ref.name}`;
    case "shell":
      return ref.tabId;
    case "party":
      return `party:${ref.room}`;
    case "page":
      // A path outside the grammar has no key: `page:` alone, which no store keeps.
      return pageTileKey(ref.path) ?? "page:";
    case "browser":
      return `browser:${ref.id}`;
  }
}

/** The name of the page a page tile key holds (`page:agents/scout` is `agents`), or null for a
 *  key that is not a page's. */
export function pageNameOfKey(key: string): string | null {
  if (!key.startsWith("page:")) return null;
  const [name = ""] = key.slice("page:".length).split("/");
  return name || null;
}

/** The pages that open in the file area, beside nav files, rather than in main's workspace. */
const FILE_AREA_PAGES: ReadonlySet<string> = new Set(["agents", "settings", "machines"]);

/** Whether a page tile key opens in the file area. */
export function isFileAreaPageKey(key: string): boolean {
  const name = pageNameOfKey(key);
  return name !== null && FILE_AREA_PAGES.has(name);
}

/** The built-in pages a workspace's tiles can hold (SV-TW-331): each opens from a tile group's
 *  + menu as a tab of that group or as a new group. */
export const BUILT_IN_PAGES: ReadonlyArray<{ name: string; label: string }> = [
  { name: "agents", label: "Agents" },
  { name: "settings", label: "Settings" },
  { name: "machines", label: "Machines" },
];

/** The pages that belong to the whole app or this Mac, so they stay in the file area: the reason
 *  line says so where a send or drag would move one into a workspace. */
const GLOBAL_ONLY_PAGES: Readonly<Record<string, string>> = {
  settings: "Settings apply to the whole app, so they open here only.",
  machines: "Machine settings apply to this machine, so they open here only.",
};

/** Why the tab `key` is global-only (it opens in the file area only), or null when it is not. */
export function globalOnlyReason(key: string): string | null {
  const name = pageNameOfKey(key);
  return name === null ? null : (GLOBAL_ONLY_PAGES[name] ?? null);
}

const VIRTUAL_PAGE = /^virtual:\/\/([a-z0-9][a-z0-9-]{0,63})(.*)$/s;

/**
 * The tile key of the page at a virtual path, or null for a path outside the grammar:
 * `page:<name>` for `virtual://<name>`, else `page:<name>/<rest>`, the rest after the name's `/`
 * encoded (`pageArgOf`). A rest that starts with `?` or `#` keeps it, as `%3F` or `%23`, so a
 * rest that starts with either after a `/` has no key.
 */
export function pageTileKey(path: string): string | null {
  const [, name, tail] = VIRTUAL_PAGE.exec(path) ?? [];
  if (name === undefined) return null;
  if (tail === "") return `page:${name}`;
  const rest = tail.startsWith("/") ? tail.slice(1) : tail;
  if (tail.startsWith("/") ? /^[?#]/.test(rest) : !/^[?#]/.test(rest)) return null;
  const arg = pageArgOf(rest);
  return arg !== null && isPageArg(arg) && pageArgText(arg) === rest ? `page:${name}/${arg}` : null;
}

/** The virtual path a page key's rest names, or null when it is outside the grammar. */
function pagePathOf(rest: string): string | null {
  const slash = rest.indexOf("/");
  const name = slash < 0 ? rest : rest.slice(0, slash);
  if (!isPageName(name)) return null;
  if (slash < 0) return `virtual://${name}`;
  const arg = rest.slice(slash + 1);
  const text = isPageArg(arg) ? pageArgText(arg) : null;
  if (text === null) return null;
  return /^[?#]/.test(text) ? `virtual://${name}${text}` : `virtual://${name}/${text}`;
}

/** A dashboard key's rest, `<scope>:<owner>/<id>`: an org may hold `/`, a pane id never. */
const DASHBOARD_REST = /^(built-in|team|private):(.+)\/([^/]+)$/;
/** An app tile key's rest, `<scope>:<owner>/<app>/<tile>`: an org may hold `/`, an app or a tile
 *  never. */
const APP_REST = /^(private|team):(.+)\/([^/]+)\/([^/]+)$/;
/** An agent or doc key's rest, `<org>:<team>/<rest>`: an org may hold `/` but never `:`. */
const ORG_TEAM_REST = /^([^:]+):([^/]+)\/(.+)$/;

/** The ref a key names, its parts unchecked; null for a key no kind reads. */
function refOfKey(key: string): TileRef | null {
  const colon = key.indexOf(":");
  const rest = key.slice(colon + 1);
  switch (colon < 0 ? "" : key.slice(0, colon + 1)) {
    // An unprefixed key is a terminal tab id.
    case "":
      return { kind: "shell", tabId: key };
    case "dashboard:": {
      const match = DASHBOARD_REST.exec(rest);
      if (!match) return null;
      const [, scope, owner, id] = match as unknown as [
        string,
        DashboardTileRef["scope"],
        string,
        string,
      ];
      if (scope !== "team") return { kind: "dashboard", ref: { scope, org: owner, id } };
      const at = owner.lastIndexOf(":");
      const [org, team] = [owner.slice(0, at), owner.slice(at + 1)];
      return at < 0 ? null : { kind: "dashboard", ref: { scope, org, team, id } };
    }
    case "doc:": {
      const [, org, team, path] = ORG_TEAM_REST.exec(rest) ?? [];
      return path === undefined ? null : { kind: "file", org, team, path };
    }
    case "docpath:": {
      const [, org, team, path] = ORG_TEAM_REST.exec(rest) ?? [];
      return path === undefined ? null : { kind: "path", org, team, path };
    }
    case "app:": {
      const [, scope, owner, app, tile] = APP_REST.exec(rest) ?? [];
      if (tile === undefined) return null;
      if (scope === "private") return { kind: "app", scope, org: owner, app, tile };
      const at = owner.lastIndexOf(":");
      if (at < 0) return null;
      return {
        kind: "app",
        scope: "team",
        org: owner.slice(0, at),
        team: owner.slice(at + 1),
        app,
        tile,
      };
    }
    case "agent:": {
      const [, org, team, name] = ORG_TEAM_REST.exec(rest) ?? [];
      return name === undefined ? null : { kind: "agent", org, team, name };
    }
    case "story-page:":
      return { kind: "story", storyId: rest };
    case "diff:": {
      const [, kind, id] = /^(context|source):(.*)$/.exec(rest) ?? [];
      if (id === undefined) return null;
      return { kind: "diff", worktree: { kind: kind as "context" | "source", id } };
    }
    case "notes:":
      return { kind: "notes", id: rest };
    case "inbox:":
      return { kind: "inbox", org: rest };
    case "party:":
      return { kind: "party", room: rest };
    case "browser:":
      return { kind: "browser", id: rest };
    case "page:": {
      const path = pagePathOf(rest);
      return path === null ? null : { kind: "page", path };
    }
    // A workspace's `generic:`, `root:`, `story:`, `ws:` or `integration:` id is not a tab kind.
    default:
      return null;
  }
}

/** The ref a tile key names, held to the leaf-id grammar; null for a key that names no tab
 *  kind, such as a workspace's `generic:`, `root:`, `story:`, `ws:` or `integration:` id, or a key the
 *  store would refuse. */
export function tileRefOfKey(key: string): TileRef | null {
  const ref = refOfKey(key);
  if (!ref) return null;
  // A page is read here, never from a ref (`parseTileRef`); `refOfKey` holds it to the grammar.
  const parsed: TileRefParse = ref.kind === "page" ? { ok: true, ref } : parseTileRef(ref);
  return parsed.ok && tileKeyOf(parsed.ref) === key ? parsed.ref : null;
}

/** The kind of the tab a key names, or null for a key that names none (`tileRefOfKey`). */
export function tileKindOf(key: string): TileKind | null {
  return tileRefOfKey(key)?.kind ?? null;
}

/** Whether a kind's body is a terminal, held to one live copy. */
function isTerminalKind(kind: TileKind): boolean {
  return kind === "agent" || kind === "shell";
}

export type TileRefParse = { ok: true; ref: TileRef } | { ok: false; reason: string };

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** Reads a ref from an untrusted value: an MCP argument, a drop payload or a saved tab. */
export function parseTileRef(value: unknown): TileRefParse {
  if (typeof value !== "object" || value === null) return refused("A tile ref is an object.");
  const v = value as Record<string, unknown>;
  switch (v.kind) {
    case "workspace":
      return refused(WORKSPACE_REF_REASON);
    case "page":
      return refused(PAGE_REF_REASON);
    case "dashboard": {
      const ref = v.ref as Record<string, unknown> | null | undefined;
      const scope = ref?.scope;
      if (scope !== "built-in" && scope !== "team" && scope !== "private")
        return refused("A dashboard ref needs a scope: built-in, team or private.");
      if (!isText(ref?.org) || !isText(ref?.id))
        return refused("A dashboard ref needs an org and an id.");
      if (scope === "team" && !isText(ref?.team))
        return refused("A team dashboard ref needs its team.");
      if (!isRepoSlug(ref.org) || (scope === "team" && !isSegment(ref.team as string)))
        return refused("A dashboard ref's org or team is not valid.");
      if (!isPaneId(ref.id)) return refused("A dashboard ref's id is not a pane id.");
      const team = scope === "team" ? { team: ref?.team as string } : {};
      return {
        ok: true,
        ref: { kind: "dashboard", ref: { scope, org: ref.org, ...team, id: ref.id } },
      };
    }
    case "file":
      if (!isText(v.org) || !isText(v.team) || !isText(v.path))
        return refused("A file ref needs an org, a team and a path.");
      if (!isRepoSlug(v.org) || !isSegment(v.team))
        return refused("A file ref's org or team is not valid.");
      if (!isDocPath(v.path))
        return refused("A file ref's path is a normalized path in the team's content.");
      return { ok: true, ref: { kind: "file", org: v.org, team: v.team, path: v.path } };
    case "path":
      if (!isText(v.org) || !isText(v.team) || !isText(v.path))
        return refused("A path ref needs an org, a team and a path.");
      if (!isRepoSlug(v.org) || !isSegment(v.team))
        return refused("A path ref's org or team is not valid.");
      if (!isAbsoluteFilePath(v.path))
        return refused("A path ref's path is an absolute, local path with no . or .. segment.");
      return { ok: true, ref: { kind: "path", org: v.org, team: v.team, path: v.path } };
    case "app": {
      const scope = v.scope;
      if (scope !== "private" && scope !== "team")
        return refused("An app tile ref needs a scope: private or team.");
      if (!isText(v.org) || !isText(v.app) || !isText(v.tile))
        return refused("An app tile ref needs an org, an app and a tile.");
      if (scope === "team" && !isText(v.team))
        return refused("A team app's tile ref needs its team.");
      if (!isRepoSlug(v.org) || (scope === "team" && !isSegment(v.team as string)))
        return refused("An app tile ref's org or team is not valid.");
      if (!isSegment(v.app) || !isLocalId(v.tile))
        return refused("An app tile ref's app or tile is not valid.");
      const team = scope === "team" ? { team: v.team as string } : {};
      return {
        ok: true,
        ref: { kind: "app", scope, org: v.org, ...team, app: v.app, tile: v.tile },
      };
    }
    case "story":
      if (!isText(v.storyId) || !isLocalId(v.storyId))
        return refused("A story ref needs a valid storyId.");
      return { ok: true, ref: { kind: "story", storyId: v.storyId } };
    case "diff": {
      const worktree = v.worktree as Record<string, unknown> | null | undefined;
      const kind = worktree?.kind;
      if (
        (kind !== "context" && kind !== "source") ||
        !isText(worktree?.id) ||
        !isLocalId(worktree.id)
      )
        return refused("A diff ref needs a context or source worktree and its id.");
      return { ok: true, ref: { kind: "diff", worktree: { kind, id: worktree.id } } };
    }
    case "notes":
      if (v.id !== undefined && !(isText(v.id) && isLocalId(v.id)))
        return refused("A notes id is a local id.");
      return {
        ok: true,
        ref: v.id === undefined ? { kind: "notes" } : { kind: "notes", id: v.id },
      };
    case "inbox":
      if (!isText(v.org) || !isRepoSlug(v.org)) return refused("An inbox ref needs a valid org.");
      return { ok: true, ref: { kind: "inbox", org: v.org } };
    case "agent":
      if (!isText(v.org) || !isText(v.team) || !isText(v.name))
        return refused("An agent ref needs an org, a team and a name.");
      if (!isRepoSlug(v.org) || !isSegment(v.team) || !isSegment(v.name))
        return refused("An agent ref's org, team or name is not valid.");
      return { ok: true, ref: { kind: "agent", org: v.org, team: v.team, name: v.name } };
    case "shell":
      if (!isText(v.tabId) || !isLocalId(v.tabId))
        return refused("A shell ref needs a valid tabId.");
      return { ok: true, ref: { kind: "shell", tabId: v.tabId } };
    case "party":
      if (!isText(v.room) || !isRoomId(v.room))
        return refused("A party ref needs a workspace's room id.");
      return { ok: true, ref: { kind: "party", room: v.room } };
    case "browser":
      if (!isText(v.id) || !isLocalId(v.id)) return refused("A browser ref needs a local id.");
      return { ok: true, ref: { kind: "browser", id: v.id } };
    default:
      return refused(`No tile kind ${JSON.stringify(v.kind)}.`);
  }
}

function refused(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** Where a terminal's one live copy is, if it is live. */
export type TerminalPlace = { where: "cli-workspace" } | { where: "tile"; cell: string };

export interface TileOpenContext {
  /** The tile the ref opens in. */
  cell: string;
  /** The cell of the shown group already holding a key as a tab, or null. */
  cellHolding(key: string): string | null;
  /** Where a terminal key is live: the CLI workspace, a tile of the shown group, or another
   *  tile anywhere (`cell` is then one the shown group does not hold). Null when not live. */
  terminalPlace(key: string): TerminalPlace | null;
}

export type TileOpenCheck =
  | { status: "open"; ref: TileRef; key: string; leavesCliWorkspace: boolean }
  | { status: "focus"; key: string; cell: string }
  | { status: "refused"; reason: string };

/** The one check of opening a value as a tab of `context.cell`. */
export function checkTileOpen(value: unknown, context: TileOpenContext): TileOpenCheck {
  const parsed = parseTileRef(value);
  if (!parsed.ok) return { status: "refused", reason: parsed.reason };
  const key = tileKeyOf(parsed.ref);
  const holder = context.cellHolding(key);
  if (holder !== null) return { status: "focus", key, cell: holder };
  let leavesCliWorkspace = false;
  if (isTerminalKind(parsed.ref.kind)) {
    const place = context.terminalPlace(key);
    if (place?.where === "tile") return { status: "refused", reason: LIVE_ELSEWHERE_REASON };
    leavesCliWorkspace = place?.where === "cli-workspace";
  }
  return { status: "open", ref: parsed.ref, key, leavesCliWorkspace };
}
