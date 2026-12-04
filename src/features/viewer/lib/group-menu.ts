// SPDX-License-Identifier: MIT
/**
 * What the group menu and ⌃⌘1…9 do with a team's named groups, tiles on only.
 *
 * - A group shows its own tiles: its rail of the foreground. Switching shows them in one store
 *   write, so the tile host draws the new tree in one frame and a tile in both trees keeps its
 *   node. The status line says "‹N› tiles". Focus goes into the group: to the tile it was on the
 *   last time that group showed, else to the member workspace used last, which becomes the
 *   active workspace.
 * - Keys are positional: the Nth group holds ⌃⌘N, and a group past the ninth has none. A Delete
 *   moves later groups up one key; its Undo puts the group back in its place, so every key too.
 * - Save as group copies the tiles that show into a new group and shows it. A name holds up to
 *   40 characters, and a taken name gets " 2" (Rename the same).
 * - Choosing or focusing a workspace outside the group that shows goes back to the view the first
 *   switch left, and focus stays where the person put it.
 *
 * The groups are the window's own with tiles on (`namedGroupsByTeam`): Save as, Rename and Delete
 * never write today's groups (`workspace_group_edit`, `save_workspace_groups`). A group's tiles
 * are saved to its group file through `group_commit`.
 */
import { getActiveTeamKey, teamKeyHasTeam } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { layoutFileRef, saveLayout } from "@/shared/stores/layout-store-client";
import { CANT_BE_READ, isUnreadableGroupFile } from "@/shared/stores/unreadable-group-files";
import { postStatusLine } from "@/shared/stores/status-line-store";
import {
  activeRailKey,
  defaultForegroundLayout,
  selectForegroundTileRoot,
  shownGroupsOf,
  useViewerStore,
  type ForegroundLayout,
  type ViewerState,
} from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import { activateAndFocusTrayWorkspace } from "./focus-cascade";
import { pickMruResumeTarget } from "./group-workspaces-by-epic";
import { closeAndKeepInApp } from "./story-workspace-app";
import { focusedTileOf, focusTileCell } from "./tile-key-actions";
import {
  customGroupId,
  customRailKey,
  validateGroupEdit,
  type GroupEdit,
  type WorkspaceGroup,
} from "./workspace-groups";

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
  shownGroupsOf(useViewerStore.getState(), teamKey);

/** The named group a store state shows for `teamKey`, or null for a workspace view. */
export function shownGroupIdIn(s: ViewerState, teamKey: string): string | null {
  const rail = activeRailKey(s, teamKey);
  return rail === null ? null : customGroupId(rail);
}

/** The named group `teamKey` shows, or null for a workspace view. */
export function shownGroupId(teamKey: string): string | null {
  return shownGroupIdIn(useViewerStore.getState(), teamKey);
}

/** Per team and view, the tile focus was on when the view was left. */
const focusOf = new Map<string, string>();
const viewKey = (teamKey: string, rail: string | null) => `${teamKey}\u0000${rail ?? ""}`;

/** Keeps the tile focus is on as the one to go back to in the view that shows. */
function keepFocus(teamKey: string): void {
  const focused = focusedTileOf(teamKey);
  if (focused)
    focusOf.set(viewKey(teamKey, activeRailKey(useViewerStore.getState(), teamKey)), focused);
}

/** Moves focus into group `group`, which now shows: to the tile it was on there last (unless
 *  that is a workspace outside the group), else the member workspace used last. A member it lands on becomes the active workspace. */
function focusInto(teamKey: string, group: WorkspaceGroup): void {
  const s = useViewerStore.getState();
  const leaves = leafWorkspaceIds(selectForegroundTileRoot(s, teamKey));
  const back = focusOf.get(viewKey(teamKey, customRailKey(group.id)));
  const members = (s.workspaces[teamKey] ?? []).filter((w) => group.workspaceIds.includes(w.id));
  const memberBack = back && members.some((w) => w.id === back) ? back : undefined;
  const target = memberBack ?? pickMruResumeTarget(members, s.mruWorkspaceStack[teamKey] ?? []);
  // Focus on another workspace's tile would make it active and leave the group at once.
  const backIsWorkspace = (s.workspaces[teamKey] ?? []).some((w) => w.id === back);
  if (back && !memberBack && !backIsWorkspace && leaves.includes(back)) {
    // A doc, agent or dashboard tile: the group's workspace is active behind it.
    if (target) s.activateTrayWorkspace(teamKey, target);
    focusTileCell(teamKey, back);
  } else if (target) activateAndFocusTrayWorkspace(teamKey, target);
}

/** Shows group `group` in one write, with `seed` as its layout, and moves focus into it. */
function showGroup(teamKey: string, group: WorkspaceGroup, seed?: ForegroundLayout): void {
  keepFocus(teamKey);
  useViewerStore.getState().switchGroup(teamKey, customRailKey(group.id), seed);
  focusInto(teamKey, group);
}

/** Shows group `groupId` of `teamKey`. False with tiles off, an unknown group, or it showing. */
export async function switchToGroup(teamKey: string, groupId: string): Promise<boolean> {
  if (!(await tilesEnabled())) return false;
  const group = groupsOf(teamKey).find((g) => g.id === groupId);
  if (!group || shownGroupId(teamKey) === groupId) return false;
  const file = await groupFileOf(teamKey, groupId);
  if (isUnreadableGroupFile(file.org, file.id)) {
    // The tiles that show stay: the store never reads or writes a file it can't read.
    postStatusLine({ key: GROUP_LINE, kind: "info", text: `${group.name} ${CANT_BE_READ}` });
    return false;
  }
  showGroup(teamKey, group);
  const root = selectForegroundTileRoot(useViewerStore.getState(), teamKey);
  postStatusLine({
    key: GROUP_LINE,
    kind: "info",
    text: tilesText(leafWorkspaceIds(root).length),
  });
  return true;
}

/** The org and id of the group file holding group `groupId`'s tiles: its rail's. */
export async function groupFileOf(
  teamKey: string,
  groupId: string,
): Promise<{ org: string; id: string }> {
  const { org, file } = await layoutFileRef({
    kind: "foreground",
    teamKey,
    railKey: customRailKey(groupId),
  });
  return { org, id: file.id };
}

/** ⌃⌘`n`: shows the group holding key `n`. False when none does. */
export function switchToGroupKey(teamKey: string, n: number): Promise<boolean> {
  const group = n <= GROUP_KEY_COUNT ? groupsOf(teamKey)[n - 1] : undefined;
  return group ? switchToGroup(teamKey, group.id) : Promise.resolve(false);
}

/** Goes back to the view the first switch left, when a group shows and workspace
 *  `workspaceId` is not in it, so a workspace chosen or focused outside it shows. Focus stays
 *  where the person put it. */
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

/**
 * Shows `workspaceId` in the bottom slot and focuses it, as a strip click does: the slot label's
 * pick, and any later route that puts a workspace there. The slot shows the active context repo's
 * active workspace, so a group shown without it is left first; the workspace shown before stays
 * open. No context repo open, nothing happens.
 */
export function placeInBottomSlot(workspaceId: string): void {
  const teamKey = getActiveTeamKey();
  if (!teamKeyHasTeam(teamKey)) return;
  leaveGroupFor(teamKey, workspaceId);
  activateAndFocusTrayWorkspace(teamKey, workspaceId);
}

/** Goes back to the view the first switch left when group `groupId` shows: it opened in a
 *  window of its own. */
function leaveShownGroup(teamKey: string, groupId: string): void {
  if (shownGroupId(teamKey) === groupId) leaveGroup(teamKey);
}

/** Leaves what `main` shows of `teamKey` when its file opened in a window of its own: a group
 *  goes back to the view its switch left, Home to the grouped view, which shows the rail the
 *  strip has selected. A rail that is no file (an epic's) has nothing to leave. */
export function leaveShown(teamKey: string, railKey: string | null): void {
  if (railKey === null) {
    useViewerStore.getState().setTrayMode(teamKey, "grouped");
    return;
  }
  const groupId = customGroupId(railKey);
  if (groupId !== null) leaveShownGroup(teamKey, groupId);
}

/** Goes back to the view the first switch left, keeping the group's focused tile for later. */
function leaveGroup(teamKey: string): void {
  keepFocus(teamKey);
  useViewerStore.getState().switchGroup(teamKey, null);
}

/** Writes `teamKey`'s named groups after `edit`, checked as the store checks today's. The
 *  problem, else null. */
function writeGroups(teamKey: string, edit: GroupEdit, next: WorkspaceGroup[]): string | null {
  const s = useViewerStore.getState();
  const all = [
    ...(s.workspaces[teamKey] ?? []),
    ...Object.values(s.softClosedWorkspaces[teamKey] ?? {}).map((v) => v.workspace),
  ];
  const problem = validateGroupEdit(groupsOf(teamKey), edit, all);
  if (problem) return problem;
  s.setNamedGroups(teamKey, next);
  return null;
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
  const group: WorkspaceGroup = {
    id: crypto.randomUUID(),
    name: freeGroupName(groups, name),
    workspaceIds,
  };
  const refused = writeGroups(teamKey, { action: "create", name: group.name, workspaceIds }, [
    ...groups,
    group,
  ]);
  if (refused) return refused;
  const rail = customRailKey(group.id);
  showGroup(teamKey, group, defaultForegroundLayout({ preset: "custom", root }));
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
  const groups = groupsOf(teamKey);
  const free = freeGroupName(groups, name, groupId);
  return writeGroups(
    teamKey,
    { action: "rename", groupId, name: free },
    groups.map((g) => (g.id === groupId ? { ...g, name: free } : g)),
  );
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
  const layout =
    useViewerStore.getState().foregroundLayoutByRail[teamKey]?.[customRailKey(groupId)];
  const showed = shownGroupId(teamKey) === groupId;
  const refused = writeGroups(
    teamKey,
    { action: "delete", groupId },
    groups.filter((g) => g.id !== groupId),
  );
  if (refused) return refused;
  if (showed) leaveGroup(teamKey);
  postStatusLine({
    key: GROUP_LINE,
    kind: "undo",
    text: `Deleted ${group.name}`,
    action: {
      label: "Undo",
      run: () => {
        const now = groupsOf(teamKey);
        const back = writeGroups(teamKey, { action: "restore", group, index }, [
          ...now.slice(0, index),
          group,
          ...now.slice(index),
        ]);
        if (back) {
          postStatusLine({ key: GROUP_LINE, kind: "info", text: back });
          return;
        }
        // The group's tiles stay in its rail; showing it again puts its layout back with it.
        if (showed) showGroup(teamKey, group, layout);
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

/** Forgets the focus kept, for tests. */
export function resetGroupMenuForTests(): void {
  focusOf.clear();
}
