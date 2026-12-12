// SPDX-License-Identifier: MIT
/**
 * Turns each saved tile layout (the old ⌃⌘N "Save as group…" layouts, `saved-layouts.ts`) into a
 * named workspace of the same name, once per team and per window. A name a workspace already has
 * stays on both: the migrated one gets " 2" (`createNamedWorkspace`).
 *
 * A layout's tiles come from its group file (its old rail's), else from the arrangement the
 * window kept for it. In the layout's order, its workspace tiles become the new workspace's
 * children (one that already has a parent stays where the person put it) and its other tiles
 * (files, dashboards, rooms) its joined tabs, so they come back in that order when it opens.
 *
 * Each layout is dropped from the saved state, and saved, as soon as its workspace is made, and
 * a team is flagged only once all of its layouts are: a run that fails before a workspace is made
 * keeps what is left for the next launch, and nothing is made twice, even when a later step fails
 * or the window closes. A member that can't be placed under it is logged and left where it is.
 */
import { moveWorkspace, parentMapOf } from "@/features/workspaces-nav/lib/workspace-placement";
import { parentOf } from "@/features/workspaces-nav/lib/workspace-parents";
import { logger } from "@/shared/lib/logger";
import { readLayout } from "@/shared/stores/layout-store-client";
import {
  closeNamedWorkspace,
  createNamedWorkspace,
  namedWorkspaceRows,
  setNamedWorkspaceTabs,
} from "@/shared/stores/named-workspaces";
import { cellsOfTeam, keepsTab, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { tabsOf, type CellTabsMap } from "@/shared/tiling/tile-tabs";

import { customRailKey, type WorkspaceGroup } from "./named-groups";
import { dropSavedLayout, savedLayoutsOf, savedLayoutTeams } from "./saved-layouts";

/** What a layout becomes: its workspace's children and joined tabs, each in the layout's order. */
export interface LayoutPlan {
  children: string[];
  tabs: string[];
}

/**
 * The plan for `layout`, whose tiles are `root`'s leaves and their cells' tabs in `cells`. A leaf
 * `isWorkspace` names is a child; any other tile a workspace keeps as a tab is a tab. A member
 * the tree no longer shows still becomes a child, after the ones it shows.
 */
export function planLayout(
  layout: Pick<WorkspaceGroup, "workspaceIds">,
  root: MosaicNode | null,
  cells: CellTabsMap,
  isWorkspace: (id: string) => boolean,
): LayoutPlan {
  const children: string[] = [];
  const tabs: string[] = [];
  for (const leaf of leafWorkspaceIds(root)) {
    if (isWorkspace(leaf)) {
      if (!children.includes(leaf)) children.push(leaf);
      continue;
    }
    for (const key of tabsOf(cells, leaf).keys)
      if (keepsTab(key) && !isWorkspace(key) && !tabs.includes(key)) tabs.push(key);
  }
  for (const id of layout.workspaceIds) if (!children.includes(id)) children.push(id);
  return { children, tabs };
}

/** Every workspace id `teamKey` knows: its open and minimized ones, and the named ones. */
function workspaceIdsOf(teamKey: string): Set<string> {
  const s = useViewerStore.getState();
  return new Set([
    ...(s.workspaces[teamKey] ?? []).map((w) => w.id),
    ...Object.keys(s.softClosedWorkspaces[teamKey] ?? {}),
    ...namedWorkspaceRows().map((r) => r.id),
  ]);
}

/** The tiles layout `id` of `teamKey` held: its group file's, else the window's kept copy. */
async function layoutRoot(teamKey: string, id: string): Promise<MosaicNode | null> {
  const railKey = customRailKey(id);
  const fromFile = await readLayout({ kind: "foreground", teamKey, railKey });
  if (fromFile) return fromFile;
  return useViewerStore.getState().foregroundLayoutByRail[teamKey]?.[railKey]?.root ?? null;
}

/** Makes layout `layout` of `teamKey` into a closed named workspace; returns its id. */
async function migrateOne(teamKey: string, layout: WorkspaceGroup): Promise<string> {
  const root = await layoutRoot(teamKey, layout.id);
  const known = workspaceIdsOf(teamKey);
  const plan = planLayout(
    layout,
    root,
    cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey),
    (id) => known.has(id),
  );
  const id = createNamedWorkspace({ name: layout.name, createdBy: "person" });
  setNamedWorkspaceTabs(id, plan.tabs.length > 0 ? { keys: plan.tabs } : undefined);
  closeNamedWorkspace(id);
  // Made: the layout goes now, saved at once, so nothing after this makes it a second time.
  useViewerStore.getState().forgetLayout(teamKey, customRailKey(layout.id));
  dropSavedLayout(teamKey, layout.id);
  useViewerStore.getState().persistState();
  for (const child of plan.children) {
    if (parentOf(parentMapOf(teamKey), child) !== undefined) continue;
    try {
      // A member gone from every list (closed for good) is no workspace to place.
      moveWorkspace(teamKey, child, id);
    } catch (error) {
      logger.warn("viewer", `placing ${child} under the layout ${layout.name}: ${String(error)}`);
    }
  }
  return id;
}

let running: Promise<void> | null = null;

/**
 * Runs the migration over every team with layouts left and not flagged yet. One run at a time;
 * a call during a run waits for it. A layout that fails is logged and kept, and its team stays
 * unflagged.
 */
export function migrateLayouts(): Promise<void> {
  // Cleared after the run settles, never inside it: a run that awaits nothing would clear it
  // before it is set.
  running ??= migrateAll().finally(() => {
    running = null;
  });
  return running;
}

async function migrateAll(): Promise<void> {
  for (const teamKey of savedLayoutTeams()) {
    if (useViewerStore.getState().layoutsMigrated[teamKey]) {
      for (const layout of savedLayoutsOf(teamKey)) dropSavedLayout(teamKey, layout.id);
      continue;
    }
    let failed = false;
    for (const layout of savedLayoutsOf(teamKey)) {
      try {
        await migrateOne(teamKey, layout);
      } catch (error) {
        failed = true;
        logger.warn("viewer", `migrating the layout ${layout.name}: ${String(error)}`);
      }
    }
    if (!failed) useViewerStore.getState().markLayoutsMigrated(teamKey);
  }
  useViewerStore.getState().persistState();
}
