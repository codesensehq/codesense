// SPDX-License-Identifier: MIT
/**
 * The MCP tile tools that rearrange: `tile.move`, `tile.close` and `tile.openIn`, run on one
 * scope's tiles. Each is the person's own gesture on the layout as it is (the Move to ▸ menu's
 * `menuDropOf`, the tab close, Open to the side), committed once, so one undo step takes it back,
 * and none moves keyboard focus. A group is named by its `tileId` or its exact name; a tab by its
 * key or its exact title. An unknown or ambiguous one, or a gesture that is refused or changes
 * nothing, throws the message the tool returns.
 */
import { isWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { namedWorkspaceById, namedWorkspaceByName } from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { moveTab, openTab, tabsOf, TABS_MAX } from "@/shared/tiling/tile-tabs";
import type { LayoutActor } from "@/shared/tiling/layout-undo";
import type { TileDirection } from "@/shared/tiling/tile-keys";
import type { TileDropSide } from "@/shared/tiling/zones";

import {
  closeTabInTiles,
  closeTileIn,
  commitTileLayout,
  focusTileCell,
  forgetFileTileState,
  groupLockProblem,
  groupNameOfTile,
  liveCopyOf,
  moveGroup,
  moveTabToScope,
  tileGroupsOf,
  tileLayoutOf,
  tileNameOf,
  workspaceLeavesOf,
  type TileGroupRow,
} from "./tile-key-actions";
import { sideDropOf, type MoveTarget } from "./tile-menu-drop";
import { postMoveHint } from "./tile-move-hint";
import { moveTileTab, moveWholeTile } from "./tile-menu-moves";
import { moveStripSession } from "./tile-strip-session";
import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { moveSessionToWorkspace } from "./session-to-workspace";
import { focusedScopeId, teamOfScope, type TileScopeId } from "./tile-scope";

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** What `to.workspace` says for the team's own tiles, the ones no workspace's own tiles are. */
const FOREGROUND = "foreground";

const SIDES: Readonly<Record<string, TileDropSide>> = {
  center: "center",
  left: "left",
  right: "right",
  top: "top",
  above: "top",
  bottom: "bottom",
  below: "bottom",
};

/** The side an agent named, as the kit says it; why none, when it names none. */
function sideOf(value: unknown): TileDropSide | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const side = typeof value === "string" ? SIDES[value.trim().toLowerCase()] : undefined;
  if (!side)
    throw new Error(`side is one of center, left, right, top or bottom, not ${String(value)}`);
  return side;
}

const DIRECTIONS: readonly TileDirection[] = ["left", "right", "up", "down"];

/** The way an agent named a whole group's move, or none. */
function directionOf(value: unknown): TileDirection | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const way = DIRECTIONS.find((d) => typeof value === "string" && value.trim().toLowerCase() === d);
  if (!way) throw new Error(`direction is one of left, right, up or down, not ${String(value)}`);
  return way;
}

/**
 * The scope whose groups a request acts on: the focused one, or with `workspace` (a workspace's
 * name or id, as workspace_list shows it) the workspace's own tiles, while a slot area shows
 * them. A workspace with no tiles of its own has no groups to act on.
 */
export function scopeForWorkspace(workspace: unknown): TileScopeId {
  const ref = text(workspace);
  if (!ref) return focusedScopeId();
  const row = namedWorkspaceById(ref) ?? namedWorkspaceByName(ref);
  if (!row) throw new Error(`No workspace ${ref}`);
  const state = useViewerStore.getState();
  for (const [teamKey, list] of Object.entries(state.workspaces)) {
    const ws = list.find((w) => w.id === row.id);
    if (!ws) continue;
    const key = workspaceKey(teamKey, ws);
    if (Object.hasOwn(state.workspaceTileLayout, key)) return key;
  }
  throw new Error(`${row.name} shows no tile groups of its own to act on`);
}

/** The name of the scope's workspace for a reply; null for the team's foreground. */
export function workspaceNameOf(scopeId: TileScopeId): string | null {
  if (!isWorkspaceKey(scopeId)) return null;
  const state = useViewerStore.getState();
  const ws = (state.workspaces[teamOfScope(scopeId)] ?? []).find(
    (w) => workspaceKey(teamOfScope(scopeId), w) === scopeId,
  );
  return (ws && namedWorkspaceById(ws.id)?.name) ?? null;
}

/** The open group of `scopeId` that `ref` (a tileId, else an exact name) names. */
function openGroupOf(scopeId: TileScopeId, ref: unknown, what = "group"): TileGroupRow {
  const name = text(ref);
  if (!name) throw new Error(`give the ${what} by tileId or name`);
  const groups = tileGroupsOf(scopeId);
  if (!groups) throw new Error("tiles are off or no tile is on screen");
  const byId = groups.filter((g) => g.tileId === name);
  const hits = byId.length > 0 ? byId : groups.filter((g) => g.name === name);
  if (hits.length === 0) throw new Error(`no group ${name}`);
  if (hits.length > 1) throw new Error(`more than one group is named ${name}; use its tileId`);
  const [group] = hits;
  if (group.coveredBy) {
    throw new Error(`${group.name} is covered by ${group.coveredBy}; the person uncovers it first`);
  }
  return group;
}

/** `key` of the tab that `ref` (a key, else an exact title) names in `cell`, or in any open group
 *  of the scope with no `cell`. */
function tabOf(scopeId: TileScopeId, ref: unknown, cell?: string): { cell: string; key: string } {
  const want = text(ref);
  if (!want) throw new Error("give the tab by key or title");
  const layout = tileLayoutOf(scopeId);
  const workspaces = workspaceLeavesOf(teamOfScope(scopeId));
  const cells = cell ? [cell] : leafWorkspaceIds(layout.tree);
  // Every group's tabs, a workspace's tile's too; its own key stands for its terminals, no tab.
  const held = cells.flatMap((c) =>
    tabsOf(layout.cells, c)
      .keys.filter((key) => !(workspaces.has(c) && key === c))
      .map((key) => ({ cell: c, key })),
  );
  const byKey = held.filter((t) => t.key === want);
  const hits = byKey.length > 0 ? byKey : held.filter((t) => tileNameOf(scopeId, t.key) === want);
  if (hits.length === 0) throw new Error(`no tab ${want}${cell ? " in that group" : ""}`);
  if (hits.length > 1) throw new Error(`more than one tab is titled ${want}; use its key`);
  return hits[0];
}

/** What a move did, as the tool replies. */
function movedReply(scopeId: TileScopeId, key: string | null, cell: string, side: TileDropSide) {
  const layout = tileLayoutOf(scopeId);
  const where = key
    ? (leafWorkspaceIds(layout.tree).find((c) => tabsOf(layout.cells, c).keys.includes(key)) ??
      cell)
    : cell;
  return {
    ...(key ? { tab: key } : {}),
    tileId: where,
    group: groupNameOfTile(scopeId, where) ?? where,
    side,
  };
}

/**
 * `tile.move`: a tab, or with no `tab` the whole group `group`, to `to`: into another group
 * (`center`), or a new group on a side of one (`left`, `right`, `top`, `bottom`). With no
 * `to.group` a tab goes beside its own group, which splits it out. `to.before` or `to.after` (a
 * tab of the same group), or `to.index`, reorders a tab inside its group. `to.direction` moves the
 * whole group one step that way (`moveGroup`), as the agent's undo step when it names its
 * `session`, never taking the focus.
 */
export function moveRequest(args: Record<string, unknown>): unknown {
  const scopeId = scopeForWorkspace(args.workspace);
  const to = (typeof args.to === "object" && args.to !== null ? args.to : {}) as Record<
    string,
    unknown
  >;
  const side = sideOf(to.side);
  const strip = text(args.stripSession);
  if (strip) {
    if (text(args.tab) || text(args.group)) {
      throw new Error("sessionId moves a strip session: give no tab or group, only to");
    }
    // To another workspace: the session moves there as its shown terminal tab.
    const workspace = text(to.workspace);
    if (workspace) return moveSessionToWorkspace(strip, workspace);
    // A session in a workspace's terminal strip moves into the tiles on screen as a tab.
    const session = text(args.session);
    const by: LayoutActor = session ? { kind: "agent", id: session } : { kind: "person" };
    const target = text(to.group) ? openGroupOf(scopeId, to.group, "target group") : null;
    return moveStripSession(strip, { group: target?.tileId ?? null, side: side ?? null }, by);
  }
  if (text(to.workspace)) {
    const across = moveAcrossRequest(scopeId, args, to, side);
    if (across) return across;
  }
  const tabRef = text(args.tab);
  const fromRef = text(args.group);
  const from = fromRef ? openGroupOf(scopeId, fromRef) : null;
  const tab = tabRef ? tabOf(scopeId, tabRef, from?.tileId) : null;
  const source = tab?.cell ?? from?.tileId;
  if (!source) throw new Error("give a tab, or the group to move");
  // A locked group keeps its place; its tabs still move out of it.
  const locked = !tab && groupLockProblem(scopeId, source);
  if (locked) throw new Error(locked);
  const way = directionOf(to.direction);
  if (way) {
    if (tab || !from) throw new Error("to.direction moves a whole group: give the group");
    const session = text(args.session);
    const by: LayoutActor = session ? { kind: "agent", id: session } : { kind: "person" };
    if (!moveGroup(scopeId, from.tileId, way, by)) {
      return { moved: false, reason: "edge", tileId: from.tileId, group: from.name };
    }
    return { moved: true, tileId: from.tileId, group: from.name, direction: way };
  }
  const order = text(to.before) ?? text(to.after);
  if (order !== undefined || typeof to.index === "number") {
    if (!tab) throw new Error("only a tab is reordered; give the tab");
    return reorder(scopeId, tab, to, side);
  }
  const target = text(to.group) ? openGroupOf(scopeId, to.group, "target group") : null;
  if (!target && !tab) throw new Error("say where the group goes: give to.group");
  const toTile: MoveTarget = { tileId: target?.tileId ?? source, side: side ?? "center" };
  if (!target && toTile.side === "center")
    throw new Error("say which group, or a side to split to");
  if (tab) {
    if (!moveTileTab(scopeId, source, tab.key, toTile, undefined, false)) {
      throw new Error(refusedMove(scopeId, source, toTile));
    }
    return movedReply(scopeId, tab.key, toTile.tileId, toTile.side);
  }
  if (!moveWholeTile(scopeId, source, toTile, false)) {
    throw new Error(refusedMove(scopeId, source, toTile));
  }
  return movedReply(scopeId, null, toTile.side === "center" ? toTile.tileId : source, toTile.side);
}

/** The running session a terminal's or an agent's tile tab shows, or null for any other tab. */
function sessionOfTerminalTab(key: string): string | null {
  const ref = tileRefOfKey(key);
  if (ref?.kind === "shell") return ref.tabId;
  if (ref?.kind !== "agent") return null;
  return runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
}

/** The target of a move to another workspace: the scope and tile it lands in. */
function homeIn(
  source: TileScopeId,
  workspace: string,
  groupRef: string | undefined,
): { scopeId: TileScopeId; cell: string; name: string; scoped: boolean } | null {
  const row = namedWorkspaceById(workspace) ?? namedWorkspaceByName(workspace);
  const teamKey = teamOfScope(source);
  const state = useViewerStore.getState();
  if (!row && workspace === FOREGROUND) {
    // The team's own tiles, which no workspace name stands for.
    if (teamKey === source) return null;
    if (!groupRef) throw new Error("name the group of the team's tiles: give to.group");
    const cell = openGroupOf(teamKey, groupRef, "target group").tileId;
    return { scopeId: teamKey, cell, name: FOREGROUND, scoped: true };
  }
  if (!row) throw new Error(`No workspace ${workspace}`);
  const ws = (state.workspaces[teamKey] ?? []).find((w) => w.id === row.id);
  if (!ws)
    throw new Error(`${row.name} is not in the same team as the tab; a move stays in one team`);
  const key = workspaceKey(teamKey, ws);
  if (Object.hasOwn(state.workspaceTileLayout, key)) {
    if (key === source) return null;
    if (groupRef)
      return {
        scopeId: key,
        cell: openGroupOf(key, groupRef, "target group").tileId,
        name: row.name,
        scoped: true,
      };
    return { scopeId: key, cell: ws.id, name: row.name, scoped: true };
  }
  if (groupRef) {
    throw new Error(
      `${row.name} shows no tile groups of its own; leave out to.group to join its tile`,
    );
  }
  return { scopeId: teamKey, cell: ws.id, name: row.name, scoped: false };
}

/**
 * `tile.move` of one tab to another workspace of the same team (`to.workspace`, or `foreground` for the team's own tiles), into its group
 * `to.group` while it shows its own tiles, else as a tab of its workspace tile, or with a side
 * in a new group beside `to.group`. Let go from where it was and placed there, which is not one
 * undo step, so the reply says how to move it back. A tab that cannot be
 * placed goes back where it was. Null when `to.workspace` is the scope the tab is in already,
 * which is an ordinary move.
 */
function moveAcrossRequest(
  scopeId: TileScopeId,
  args: Record<string, unknown>,
  to: Record<string, unknown>,
  side: TileDropSide | undefined,
): unknown {
  if (!text(args.tab))
    throw new Error(
      "a whole group does not move to another workspace; move its tabs one at a time (give the tab)",
    );
  if (text(to.before) || text(to.after) || typeof to.index === "number") {
    throw new Error("before, after and index reorder a tab inside its own group");
  }
  const fromRef = text(args.group);
  const from = fromRef ? openGroupOf(scopeId, fromRef) : null;
  const tab = tabOf(scopeId, args.tab, from?.tileId);
  // A terminal's tab: its session moves to that workspace as its shown terminal tab.
  const session = sessionOfTerminalTab(tab.key);
  if (session) return moveSessionToWorkspace(session, String(text(to.workspace)));
  const home = homeIn(scopeId, String(text(to.workspace)), text(to.group));
  if (!home) return null;
  if (side && side !== "center" && !home.scoped) {
    throw new Error(`${home.name} shows no tile groups of its own to put a new group beside`);
  }
  const back = {
    workspace: workspaceNameOf(scopeId) ?? FOREGROUND,
    group: groupNameOfTile(scopeId, tab.cell) ?? tab.cell,
  };
  const landed = moveTabToScope(tab.key, {
    scopeId: home.scopeId,
    cell: home.cell,
    side: side ?? "center",
  });
  if (!landed) {
    throw new Error(
      `${tileNameOf(scopeId, tab.key)} cannot go to ${home.name}: it is refused or changes nothing, and stays where it was`,
    );
  }
  postMoveHint(`Moved ${tileNameOf(home.scopeId, tab.key)} to ${home.name}`);
  return {
    tab: tab.key,
    tileId: landed,
    group: home.scoped ? (groupNameOfTile(home.scopeId, landed) ?? landed) : null,
    workspace: home.name,
    side: side ?? "center",
    undoable: false,
    note: `Not undoable: layout Undo can't reverse a move between workspaces. To move it back, call tile_move with tab ${JSON.stringify(tab.key)}, workspace ${JSON.stringify(home.name)} and to:{workspace:${JSON.stringify(back.workspace)}, group:${JSON.stringify(back.group)}}.`,
  };
}

/** Why a move did nothing: the group it asked for, in the words of the tool. */
function refusedMove(scopeId: TileScopeId, cell: string, to: MoveTarget): string {
  const here = groupNameOfTile(scopeId, cell) ?? cell;
  const there = groupNameOfTile(scopeId, to.tileId) ?? to.tileId;
  if (cell === to.tileId && to.side === "center") return `that is already in ${there}`;
  return `${here} cannot move to ${to.side === "center" ? "" : `${to.side} of `}${there}: it is refused or changes nothing`;
}

/** A tab placed before or after another of its group, or at an index: the tab bar's own order. */
function reorder(
  scopeId: TileScopeId,
  tab: { cell: string; key: string },
  to: Record<string, unknown>,
  side: TileDropSide | undefined,
): unknown {
  if (text(to.group) && openGroupOf(scopeId, to.group).tileId !== tab.cell) {
    throw new Error("before, after and index reorder a tab inside its own group");
  }
  if (side && side !== "center")
    throw new Error("give a side or an order (before, after, index), not both");
  const layout = tileLayoutOf(scopeId);
  const keys = tabsOf(layout.cells, tab.cell).keys;
  let index: number;
  if (typeof to.index === "number") {
    index = Math.trunc(to.index);
    if (index < 0 || index >= keys.length) throw new Error(`index is 0 to ${keys.length - 1}`);
  } else {
    const ref = text(to.before) ?? text(to.after) ?? "";
    const other = tabOf(scopeId, ref, tab.cell);
    if (other.key === tab.key) throw new Error("a tab cannot go beside itself");
    const rest = keys.filter((k) => k !== tab.key);
    const at = rest.indexOf(other.key);
    index = text(to.before) !== undefined ? at : at + 1;
  }
  const cells = moveTab(layout.cells, tab.cell, tab.key, index);
  if (cells === layout.cells) throw new Error("the tab is already there");
  commitTileLayout(scopeId, { ...layout, cells }, { gesture: "tab.reorder" });
  const order = tabsOf(tileLayoutOf(scopeId).cells, tab.cell).keys;
  return {
    tab: tab.key,
    tileId: tab.cell,
    group: groupNameOfTile(scopeId, tab.cell) ?? tab.cell,
    index: order.indexOf(tab.key),
    tabs: order,
  };
}

/**
 * `tile.close`: closes a tab (`tab`, in `group` when it names one), or with no `tab` the group
 * `group` with all its tabs, as the tab and tile closes do: the same checks, so a shell asks the person
 * and unsaved edits refuse. A covered group is refused: the person uncovers it first.
 */
export async function closeRequest(args: Record<string, unknown>): Promise<unknown> {
  const scopeId = scopeForWorkspace(args.workspace);
  const ref = text(args.group);
  if (text(args.tab)) {
    const from = ref ? openGroupOf(scopeId, ref) : null;
    const tab = tabOf(scopeId, args.tab, from?.tileId);
    const result = await closeTabInTiles(scopeId, tab.cell, tab.key, { keepFocus: true });
    if (!result) throw new Error("tiles are off or that group is not on screen");
    if (!result.closed) throw new Error(`not closed: ${result.reason}. ${result.fix}`);
    return { closed: "tab", tab: tab.key };
  }
  if (!ref) throw new Error("give a tab, or the group to close");
  const group = groupToClose(scopeId, ref);
  if (group.coveredBy) {
    throw new Error(`${group.name} is covered by ${group.coveredBy}; the person uncovers it first`);
  }
  const locked = groupLockProblem(scopeId, group.tileId);
  if (locked) throw new Error(locked);
  if (!(await closeTileIn(scopeId, group.tileId, { keepFocus: true }))) {
    throw new Error(`${group.name} was not closed: it was declined or has unsaved edits`);
  }
  return { closed: "group", tileId: group.tileId, name: group.name };
}

/** The group `ref` names, covered or not. */
function groupToClose(scopeId: TileScopeId, ref: string): TileGroupRow {
  const groups = tileGroupsOf(scopeId);
  if (!groups) throw new Error("tiles are off or no tile is on screen");
  const byId = groups.filter((g) => g.tileId === ref);
  const hits = byId.length > 0 ? byId : groups.filter((g) => g.name === ref);
  if (hits.length === 0) throw new Error(`no group ${ref}`);
  if (hits.length > 1) throw new Error(`more than one group is named ${ref}; use its tileId`);
  return hits[0];
}

/**
 * `tile.openIn`: opens `key` (already checked as a tile key by the tool) in the group `group`,
 * as its shown tab (behind the shown one with `activate: false`, as the engine decides for an
 * agent the person is not talking to), or with a `side` as a new group on that side of it. A key
 * already open somewhere in the scope is not copied: the reply says where it is. The reply says
 * whether the tab was shown, and why not when the engine refused it (`refused`).
 */
export function openInRequest(args: Record<string, unknown>): unknown {
  const scopeId = scopeForWorkspace(args.workspace);
  const key = text(args.key);
  if (!key || !tileRefOfKey(key)) throw new Error("give a tile ref to open");
  const group = openGroupOf(scopeId, args.group);
  const side = sideOf(args.side);
  const layout = tileLayoutOf(scopeId);
  const holder = leafWorkspaceIds(layout.tree).find((c) =>
    tabsOf(layout.cells, c).keys.includes(key),
  );
  if (holder) {
    const where = groupNameOfTile(scopeId, holder) ?? holder;
    throw new Error(`${key} is already open in ${where}; move it with tile_move`);
  }
  // Live in another of the team's tile trees or in another window: still no second copy.
  const live = liveCopyOf(scopeId, key);
  if (live) {
    const where = live === "window" ? "another window" : "another workspace's tiles";
    throw new Error(`${key} is already open in ${where}; move it with tile_move`);
  }
  const workspaces = workspaceLeavesOf(teamOfScope(scopeId));
  if (side && side !== "center") {
    const drop = sideDropOf(layout, workspaces, group.tileId, key, { tileId: group.tileId, side });
    if (!drop) throw new Error(`${group.name} cannot take a new group to its ${side}`);
    forgetFileTileState(key);
    commitTileLayout(scopeId, drop.layout, { gesture: "docTile.openSide" });
    // Only when the person asked to be taken there (`tile_open`'s `focus`).
    if (args.focus === true) focusTileCell(scopeId, drop.cell);
    return {
      key,
      tileId: drop.cell,
      group: groupNameOfTile(scopeId, drop.cell) ?? drop.cell,
      side,
      ...shownOf(args),
    };
  }
  if (tabsOf(layout.cells, group.tileId).keys.length >= TABS_MAX) {
    throw new Error(`${group.name} is full`);
  }
  // An older engine sends no `activate`: the tab shows, as it always did.
  const cells = openTab(layout.cells, group.tileId, key, { activate: args.activate !== false });
  forgetFileTileState(key);
  commitTileLayout(
    scopeId,
    { ...layout, cells },
    {
      gesture: "tile.open",
    },
  );
  if (args.focus === true) focusTileCell(scopeId, group.tileId);
  return { key, tileId: group.tileId, group: group.name, side: "center", ...shownOf(args) };
}

/** Whether an open showed its tab, and why not when the engine refused to (`refused`). */
function shownOf(args: Record<string, unknown>) {
  return {
    activated: args.activate !== false,
    ...(args.refused === true ? { reason: "not-talking-to" } : {}),
  };
}
