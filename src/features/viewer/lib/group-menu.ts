// SPDX-License-Identifier: MIT
/**
 * What the group menu and ⌃⌘1…9 do with a team's named groups, tiles on only.
 *
 * - A group shows its own tiles: its rail of the foreground. Switching shows them in one store
 *   write, so the tile host draws the new tree in one frame and a tile in both trees keeps its
 *   node. The status line says "‹N› tiles", and focus goes back to the tile it was on the last
 *   time that group showed.
 * - Keys are positional: the Nth group holds ⌃⌘N, and a group past the ninth has none. A Delete
 *   moves later groups up one key; its Undo puts the group back in its place, so every key too.
 * - Save as group copies the tiles that show into a new group and shows it. A name holds up to
 *   40 characters, and a taken name gets " 2" (Rename the same).
 * - Choosing a workspace outside the group that shows goes back to the view the first switch
 *   left.
 *
 * Group writes go through the store's edit boundary; a group's tiles are saved to its file.
 */
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { saveLayout } from "@/shared/stores/layout-store-client";
import { postStatusLine } from "@/shared/stores/status-line-store";
import {
  activeRailKey,
  defaultForegroundLayout,
  selectForegroundTileRoot,
  useViewerStore,
  type ForegroundLayout,
} from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import { closeAndKeepInApp } from "./story-workspace-app";
import { focusedTileOf, focusTileCell } from "./tile-key-actions";
import { customGroupId, customRailKey, type WorkspaceGroup } from "./workspace-groups";

export const GROUP_NAME_MAX = 40;
/** How many groups hold a ⌃⌘ key, one per `viewer.switch-group-N`. */
export const GROUP_KEY_COUNT = 9;
export const ONLY_GROUP = "Can't delete the only group";

/** Every group line shares one key, so a refusal replaces a switch's "‹N› tiles" at once. */
const GROUP_LINE = "group";

/** Why `name` can't name a group, or null. A taken name is no problem: it gets a number. */
export function groupNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Type a name, or press Esc to cancel.";
  if (Array.from(trimmed).length > GROUP_NAME_MAX)
    return `Keep the name to ${GROUP_NAME_MAX} characters.`;
  return null;
}

/** `name`, trimmed, or with " 2", " 3"… when another group (not `id`) has it, case aside. The
 *  number fits inside the 40 characters. */
export function freeGroupName(
  groups: readonly WorkspaceGroup[],
  name: string,
  id?: string,
): string {
  const trimmed = name.trim();
  const taken = new Set(groups.filter((g) => g.id !== id).map((g) => g.name.toLowerCase()));
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const base = Array.from(trimmed)
      .slice(0, GROUP_NAME_MAX - suffix.length)
      .join("")
      .trimEnd();
    if (!taken.has(`${base}${suffix}`.toLowerCase())) return `${base}${suffix}`;
  }
}

/** The ⌃⌘ number group `id` holds (1…9), or null past the ninth. */
export function groupKeyOf(groups: readonly WorkspaceGroup[], id: string): number | null {
  const at = groups.findIndex((g) => g.id === id);
  return at >= 0 && at < GROUP_KEY_COUNT ? at + 1 : null;
}

/** The ⌃⌘ number a new group would take, or null when all nine are held. */
export function nextFreeGroupKey(groups: readonly WorkspaceGroup[]): number | null {
  return groups.length < GROUP_KEY_COUNT ? groups.length + 1 : null;
}

export function tilesText(n: number): string {
  return n === 1 ? "1 tile" : `${n} tiles`;
}

const groupsOf = (teamKey: string): WorkspaceGroup[] =>
  useViewerStore.getState().customGroupsByTeam[teamKey] ?? [];

/** The named group `teamKey` shows, or null for a workspace view. */
export function shownGroupId(teamKey: string): string | null {
  const rail = activeRailKey(useViewerStore.getState(), teamKey);
  return rail === null ? null : customGroupId(rail);
}

/** Per team, the view a first switch left (a rail, or null for flat), to go back to. */
const left = new Map<string, string | null>();
/** Per team and view, the tile focus was on when the view was left. */
const focusOf = new Map<string, string>();
const viewKey = (teamKey: string, rail: string | null) => `${teamKey}\u0000${rail ?? ""}`;

/** Shows `rail` (null: the flat foreground) in one write, with `seed` as its layout, keeping the
 *  focused tile of the view it leaves for when that view shows again. */
function show(teamKey: string, rail: string | null, seed?: ForegroundLayout): void {
  const store = useViewerStore.getState();
  const from = activeRailKey(store, teamKey);
  const focused = focusedTileOf(teamKey);
  if (focused) focusOf.set(viewKey(teamKey, from), focused);
  if (customGroupId(from ?? "") === null && !left.has(teamKey)) left.set(teamKey, from);
  store.switchGroup(teamKey, rail, seed);
  const back = focusOf.get(viewKey(teamKey, rail));
  const root = selectForegroundTileRoot(useViewerStore.getState(), teamKey);
  if (back && leafWorkspaceIds(root).includes(back)) focusTileCell(teamKey, back);
}

/** Shows group `groupId` of `teamKey`. False with tiles off, an unknown group, or it showing. */
export async function switchToGroup(teamKey: string, groupId: string): Promise<boolean> {
  if (!(await tilesEnabled())) return false;
  if (!groupsOf(teamKey).some((g) => g.id === groupId)) return false;
  if (shownGroupId(teamKey) === groupId) return false;
  show(teamKey, customRailKey(groupId));
  const root = selectForegroundTileRoot(useViewerStore.getState(), teamKey);
  postStatusLine({
    key: GROUP_LINE,
    kind: "info",
    text: tilesText(leafWorkspaceIds(root).length),
  });
  return true;
}

/** ⌃⌘`n`: shows the group holding key `n`. False when none does. */
export function switchToGroupKey(teamKey: string, n: number): Promise<boolean> {
  const group = n <= GROUP_KEY_COUNT ? groupsOf(teamKey)[n - 1] : undefined;
  return group ? switchToGroup(teamKey, group.id) : Promise.resolve(false);
}

/** Goes back to the view the first switch left, when a group shows and workspace
 *  `workspaceId` is not in it, so a workspace chosen from the strip shows. */
export function leaveGroupFor(teamKey: string, workspaceId: string): void {
  const id = shownGroupId(teamKey);
  if (id === null) return;
  if (
    groupsOf(teamKey)
      .find((g) => g.id === id)
      ?.workspaceIds.includes(workspaceId)
  )
    return;
  leaveGroup(teamKey);
}

function leaveGroup(teamKey: string): void {
  const back = left.get(teamKey) ?? null;
  left.delete(teamKey);
  show(teamKey, back);
  left.delete(teamKey);
}

/**
 * Saves the tiles that show as a new group named `name` and shows it: the tiles and their places
 * are copied into the group's file. Its members are the workspaces showing that are in no
 * group, since a workspace is in one group at most. The problem with the name, else null.
 */
export async function saveAsGroup(teamKey: string, name: string): Promise<string | null> {
  const problem = groupNameProblem(name);
  if (problem) return problem;
  if (!(await tilesEnabled())) return null;
  const store = useViewerStore.getState();
  const groups = groupsOf(teamKey);
  const root = selectForegroundTileRoot(store, teamKey);
  const grouped = new Set(groups.flatMap((g) => g.workspaceIds));
  const open = new Set((store.workspaces[teamKey] ?? []).map((w) => w.id));
  const workspaceIds = leafWorkspaceIds(root).filter((id) => open.has(id) && !grouped.has(id));
  const result = await store.editWorkspaceGroup(teamKey, {
    action: "create",
    name: freeGroupName(groups, name),
    workspaceIds,
  });
  if (result.status === "validation") return result.message;
  if (!result.group) return null;
  const rail = customRailKey(result.group.id);
  show(teamKey, rail, defaultForegroundLayout({ preset: "custom", root }));
  saveLayout({ kind: "foreground", teamKey, railKey: rail }, root, { gesture: "group.saveAs" });
  return null;
}

/** Renames group `groupId` to `name`, by Save as group's rules. The problem, else null. */
export async function renameGroup(
  teamKey: string,
  groupId: string,
  name: string,
): Promise<string | null> {
  const problem = groupNameProblem(name);
  if (problem) return problem;
  if (!(await tilesEnabled())) return null;
  const result = await useViewerStore.getState().editWorkspaceGroup(teamKey, {
    action: "rename",
    groupId,
    name: freeGroupName(groupsOf(teamKey), name, groupId),
  });
  return result.status === "validation" ? result.message : null;
}

/**
 * Deletes group `groupId` and offers Undo on the status line, which puts it back in its place
 * with its tiles (and shows it again if it showed). The only group is refused, and the status
 * line says why. The refusal or problem, else null.
 */
export async function deleteGroup(teamKey: string, groupId: string): Promise<string | null> {
  if (!(await tilesEnabled())) return null;
  const groups = groupsOf(teamKey);
  const index = groups.findIndex((g) => g.id === groupId);
  if (index < 0) return null;
  if (groups.length === 1) {
    postStatusLine({ key: GROUP_LINE, kind: "info", text: ONLY_GROUP });
    return ONLY_GROUP;
  }
  const group = groups[index];
  const rail = customRailKey(groupId);
  const layout = useViewerStore.getState().foregroundLayoutByRail[teamKey]?.[rail];
  const showed = shownGroupId(teamKey) === groupId;
  const result = await useViewerStore
    .getState()
    .editWorkspaceGroup(teamKey, { action: "delete", groupId });
  if (result.status === "validation") return result.message;
  if (showed) leaveGroup(teamKey);
  postStatusLine({
    key: GROUP_LINE,
    kind: "undo",
    text: `Deleted ${group.name}`,
    action: {
      label: "Undo",
      run: async () => {
        const back = await useViewerStore
          .getState()
          .editWorkspaceGroup(teamKey, { action: "restore", group, index });
        if (back.status === "validation") {
          postStatusLine({ key: GROUP_LINE, kind: "info", text: back.message });
          return;
        }
        if (showed) show(teamKey, rail, layout);
        else if (layout)
          useViewerStore.setState((s) => ({
            foregroundLayoutByRail: {
              ...s.foregroundLayoutByRail,
              [teamKey]: { ...s.foregroundLayoutByRail[teamKey], [rail]: layout },
            },
          }));
      },
    },
  });
  return null;
}

/** The Workspace menu's "Close and keep the workspace": the workspace's close and keep. */
export async function closeAndKeepRow(
  teamKey: string,
  workspace: { id: string; storyId?: string | null },
): Promise<void> {
  if (!(await tilesEnabled()) || !workspace.storyId) return;
  await closeAndKeepInApp(teamKey, workspace.id, workspace.storyId);
}

/** Forgets the views and focus kept, for tests. */
export function resetGroupMenuForTests(): void {
  left.clear();
  focusOf.clear();
}
