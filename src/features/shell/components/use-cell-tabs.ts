// SPDX-License-Identifier: MIT
/**
 * A window's tabs per tile cell, for the tile host mount: each cell's ordered tabs and the one it
 * shows (`tile-cell-tabs.ts`), and the tab bar's actions on them. These are the tiles' own tabs,
 * not the viewer's.
 *
 * A tab's face names its team when it is not the team on screen, and an HTML file's carries the
 * unread badge its frame reports (`DocBadgeContext`). Each kind's controls, identity and ⋯ items
 * come from `cell-tab-parts.tsx`. A shell's or an agent's tab shows its label and renames it in
 * place (`tile-tab-rename.ts`). + New tab asks for its tile's menu (`tile-new-tab-request.ts`), the
 * same request ⌥⇧⌘N makes, and the tile's bar opens it.
 */
import { createContext, createElement, useCallback, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Loader2 } from "lucide-react";

import {
  KEYCHAIN_HINT,
  KEYCHAIN_WAIT,
  pageTabName,
  waitsForKeychain,
} from "@/features/browser/lib/browser-address";
import { useBrowserPages } from "@/features/browser/lib/browser-pages";
import type { DocBadge } from "@/features/dashboard/components/html-viewer";
import { useDashboardTabTitles } from "@/features/dashboard/lib/use-dashboard-titles";
import { tabFaceOfKey, withPrivateOverride } from "@/features/viewer/components/tile-tab-faces";
import { appTileKeyOf, useAppTileTitles } from "@/features/viewer/lib/app-tile-title";
import { adoptAppTileKeys } from "@/features/viewer/lib/not-found-actions";
import { confirmEnd } from "@/features/viewer/lib/terminal-close";
import { useDirtyTileFiles } from "@/features/viewer/lib/tile-dirty-guard";
import type { FileCopy } from "@/features/viewer/lib/tile-file-edit";
import { isPreviewIn, useTilePreviews } from "@/features/viewer/lib/tile-preview";
import { usePrivateShownTiles } from "@/features/viewer/lib/tile-private-override";
import {
  closeTabInTiles,
  closeTileIn,
  groupNameOfTile,
  renameTileGroup,
  tileKeysOn,
  toggleTileExpand,
  workspaceLeavesOf,
} from "@/features/viewer/lib/tile-key-actions";
import {
  requestNewTabMenu,
  takeNewTabMenuRequest,
  useTileNewTabRequest,
} from "@/features/viewer/lib/tile-new-tab-request";
import { renameFileTile } from "@/features/viewer/lib/file-ops";
import { closeTileTab, isTerminalTileKey } from "@/features/viewer/lib/tile-terminal-close";
import { TERMINAL_FALLBACK_NAME } from "@/features/viewer/lib/tab-names-by-session";
import {
  canRenameFileTab,
  canRenameTileTab,
  renameTileTab,
  tileTabDisplayNamesOf,
  tileTabLabelsOf,
  tileTabSessionsOf,
} from "@/features/viewer/lib/tile-tab-rename";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { TileTabsView } from "@/features/viewer/components/tile-tab-frame";
import { parseTeamKey } from "@/shared/lib/team-key";
import {
  revealWorkspaceInNav,
  workspaceOfTab,
} from "@/features/workspaces-nav/lib/workspace-reveal-request";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tileViewOf, useTileExpand } from "@/shared/stores/tile-expand";
import { selectScopeTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { useEvictedKeys } from "@/shared/tiling/tile-keep-alive";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import {
  activateTab,
  closeTab,
  replaceTab,
  tabsOf,
  type CellTabsMap,
} from "@/shared/tiling/tile-tabs";

import { sayIfCloseFails } from "../lib/close-failure-toast";

import { controlsOfTab, newTabMenuOf, tabMenuOf, tileMenuOf } from "./cell-tab-parts";
import { startTileDrag } from "./tile-drop-handler";

const NO_BADGES: ReadonlyMap<string, DocBadge> = new Map();

/** Where an HTML file's frame reports its unread badge, by tile key. */
export const DocBadgeContext = createContext<(key: string, badge: DocBadge | null) => void>(
  () => {},
);

/** The window's tabs per cell and the bar's actions on them, for the team on screen, in the tree
 *  of scope `scopeId` (the team's, or the own tree of a workspace a slot area shows). A file's
 *  tab closes as ⌘W does (`closeTabInTiles`): the last tab closes the tile, and ⇧⌘T reopens
 *  it. A terminal's close prunes the tile it empties (`tile-terminal-close.ts`). Closing the
 *  last tab of any other kind leaves the cell as it is: the tree is the team view's to change.
 *  A drag runs in the tree of `scopeId`, a shown workspace's own included; its + New tab offers
 *  what opens into that tree. */
export function useCellTabs(
  teamKey: string | null,
  scopeId: string | null = teamKey,
  copy: FileCopy = "tiles",
): {
  view: TileTabsView;
  reportBadge(key: string, badge: DocBadge | null): void;
} {
  const cells = useTileCellTabs((s) => cellsOfTeam(s.byTeam, teamKey ?? ""));
  const update = useTileCellTabs((s) => s.update);
  const setCells = useCallback(
    (change: (cells: CellTabsMap) => CellTabsMap) => {
      if (teamKey) update(teamKey, change);
    },
    [teamKey, update],
  );
  // □ expands a group over its tree, so it needs a second leaf to hide; ⧉ shows on the expanded one.
  const expandedCell = useTileExpand((s) => {
    const view = scopeId ? tileViewOf(s.byTeam, scopeId) : null;
    return view?.mode === "fill" ? view.cell : null;
  });
  const hidesSomething = useViewerStore(
    (s) => !!scopeId && leafWorkspaceIds(selectScopeTileRoot(s, scopeId)).length > 1,
  );
  const [badges, setBadges] = useState(NO_BADGES);
  const dirtyFiles = useDirtyTileFiles(copy);
  // Notes autosaves, so it marks its tab while an edit has not reached disk, not as a file's
  // unsaved edits that a close would discard.
  const notesUnsaved = useViewerStore((s) => s.noteSave !== null);
  // Tabs the keep-alive unloaded while hidden: each reloads when it shows.
  const evicted = useEvictedKeys();
  const privateShown = usePrivateShownTiles();
  // An HTML tab in a dashboard's folder is named by the dashboard's title, not its page's file.
  const dashboardTitles = useDashboardTabTitles(
    useMemo(() => [...cells.values()].flatMap(({ keys }) => keys), [cells]),
  );
  // A Browser tab is named by its page's title, with a spinner while it loads.
  const browserPages = useBrowserPages((s) => s.pages);
  // An app's tile is named by its manifest ("Gmail Inbox", not its file): named again once read.
  const appTitles = useAppTileTitles();
  // An app's page held by a file's key (a layout saved before app tiles had their own key, or a
  // page opened from the nav) becomes its app's tile: one identity.
  const tree = useViewerStore((s) => (scopeId ? selectScopeTileRoot(s, scopeId) : null));
  useEffect(() => {
    if (!scopeId) return;
    const keys = [...leafWorkspaceIds(tree), ...[...cells.values()].flatMap(({ keys }) => keys)];
    if (keys.some((key) => appTileKeyOf(key) !== null)) void adoptAppTileKeys(scopeId);
  }, [scopeId, tree, cells]);
  const previews = useTilePreviews();
  const { orgSlug = null, teamName = null } = teamKey ? parseTeamKey(teamKey) : {};
  // A shell's or an agent's label, by key, for the tabs of every cell. Each read is narrow: the
  // sessions those tabs run, then their labels, so a change to any other session, or to the
  // layout of terminals none of these tabs runs, redraws nothing here.
  const renamable = useMemo(
    () => [...cells.values()].flatMap(({ keys }) => keys.filter(canRenameTileTab)),
    [cells],
  );
  const sessions = useInboxSessionsStore(
    useShallow((s) => tileTabSessionsOf(renamable, s.sessions)),
  );
  const names = useInboxSessionsStore(
    useShallow((s) => tileTabDisplayNamesOf(renamable, s.sessions)),
  );
  const labels = useViewerStore(useShallow((s) => tileTabLabelsOf(s, renamable, sessions, names)));
  const reportBadge = useCallback((key: string, badge: DocBadge | null) => {
    setBadges((current) => {
      if (badge === null ? !current.has(key) : sameBadge(current.get(key), badge)) return current;
      const next = new Map(current);
      if (badge === null) next.delete(key);
      else next.set(key, badge);
      return next;
    });
  }, []);
  // A request for a cell's + New tab menu is taken once, by the bar that shows it, in its tree.
  const onNewTabRequest = useCallback(
    (cell: string, open: () => void) => {
      if (!scopeId) return () => {};
      const take = () => {
        if (takeNewTabMenuRequest(scopeId, cell)) open();
      };
      take();
      return useTileNewTabRequest.subscribe(take);
    },
    [scopeId],
  );
  const view = useMemo<TileTabsView>(() => {
    const describe: TileTabsView["describe"] = (key) => {
      const base = tabFaceOfKey(key, {
        onScreen: orgSlug && teamName ? { org: orgSlug, team: teamName } : null,
        badge: badges.get(key) ?? null,
      });
      // A dashboard's page is named by its title; its tooltip still names the file.
      const dashboard = dashboardTitles.get(key);
      const page = base.kind === "browser" ? browserPages[key] : undefined;
      const face = dashboard
        ? { ...base, name: dashboard }
        : page
          ? {
              ...base,
              name: pageTabName(page),
              fullName: waitsForKeychain(page)
                ? `${KEYCHAIN_WAIT} ${KEYCHAIN_HINT}`
                : page.url
                  ? `${pageTabName(page)} · ${page.url}`
                  : undefined,
              ...(page.loading
                ? {
                    icon: createElement(Loader2, {
                      size: 12,
                      className: "animate-spin opacity-70",
                    }),
                  }
                : {}),
            }
          : base;
      // A shell tab never shows its session id: its terminal's name, else "Terminal". A bare id
      // that is a workspace's keeps its own face.
      const unnamedShell =
        face.kind === "shell" &&
        face.name === key &&
        !(teamKey && workspaceLeavesOf(teamKey).has(key));
      const label = labels[key] ?? (unnamedShell ? TERMINAL_FALLBACK_NAME : undefined);
      const file = {
        dirty: dirtyFiles.has(key) || (notesUnsaved && tileKindOf(key) === "notes"),
        preview: isPreviewIn(cells, previews, key),
        unloaded: evicted.has(key),
      };
      if (privateShown.has(key)) return { ...withPrivateOverride(face), ...file };
      if (!label || label === face.name) return { ...face, ...file };
      // A renamed agent keeps its own name in the tooltip.
      const own = face.kind === "agent" ? (face.fullName ?? face.name) : null;
      return { ...face, name: label, fullName: own ? `${label} (${own})` : label };
    };
    return {
      cells,
      describe,
      onSelect: (cell, key) => setCells((c) => activateTab(c, cell, key)),
      // Every tab's ✕ closes as ⌘W does: the one tile close, which asks before it ends a shell or
      // drops unsaved edits, keeps the close for ⇧⌘T and records it for undo. With no tile on
      // screen, a terminal's or a file's still asks; any other tab leaves its bar.
      onClose: (cell, key) => {
        const inTiles = scopeId ? closeTabInTiles(scopeId, cell, key) : null;
        if (inTiles) sayIfCloseFails(inTiles, describe(key).name);
        else if (teamKey && (isTerminalTileKey(key) || tileKindOf(key) === "file")) {
          sayIfCloseFails(
            closeTileTab(teamKey, cell, key, { ask: confirmEnd }),
            describe(key).name,
          );
        } else setCells((c) => closeTab(c, cell, key).cells);
      },
      ...(scopeId
        ? {
            onMaximize: (cell: string) => void toggleTileExpand(scopeId, cell, "fill"),
            maximizedOf: (cell: string) => cell === expandedCell,
            canMaximize: () => hidesSomething,
            // The one tile close: every tab asks before it ends, saving a file's edits first.
            onCloseGroup: (cell: string) => void closeTileIn(scopeId, cell),
          }
        : {}),
      controlsOf: (key, cell) =>
        controlsOfTab(key, (to) => setCells((c) => replaceTab(c, cell, key, to))),
      // The tile host mounts only with the flag on; + New tab still asks it. In a shown
      // workspace's own tree it offers only the rows that open into that tree.
      ...(scopeId
        ? {
            onNewTab: (cell: string) => {
              if (teamKey && tileKeysOn()) requestNewTabMenu(scopeId, cell);
            },
            newTabMenuOf: (cell: string, close: () => void) =>
              newTabMenuOf(teamKey, cell, close, scopeId),
            onNewTabRequest,
          }
        : {}),
      menuOf: (key, cell) => tabMenuOf(teamKey, cell, key),
      tileMenuOf: (cell) => tileMenuOf(teamKey, cell, tabsOf(cells, cell).active),
      canRename: (key) => canRenameTileTab(key) || canRenameFileTab(key),
      onRevealTab: (key: string) => {
        const workspace = teamKey && workspaceOfTab(teamKey, scopeId, cellHoldingTab(cells, key));
        if (workspace) revealWorkspaceInNav(teamKey, workspace);
      },
      ...(scopeId
        ? {
            scopeId,
            groupNameOf: (cell: string) => groupNameOfTile(scopeId, cell),
            onRenameGroup: (cell: string, name: string) => {
              const done = renameTileGroup(scopeId, cell, name);
              return done.ok ? null : done.reason;
            },
          }
        : {}),
      onRename: (_cell, key, name) => {
        if (canRenameFileTab(key)) void renameFileTile(key, name);
        else if (teamKey)
          renameTileTab(teamKey, key, name, useInboxSessionsStore.getState().sessions);
      },
      // A tab, or the tile by its bar's empty part; a tab moved along its bar reorders.
      onDragPress: (cell, key, e) => {
        if (!teamKey || !scopeId) return;
        void startTileDrag({
          teamKey,
          scopeId,
          source: key === null ? { kind: "tile", cell } : { kind: "tab", cell, key },
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          bar: e.currentTarget.closest<HTMLElement>("[data-testid='tile-tab-bar']"),
        });
      },
    };
  }, [
    cells,
    setCells,
    badges,
    dirtyFiles,
    notesUnsaved,
    evicted,
    privateShown,
    dashboardTitles,
    browserPages,
    appTitles,
    previews,
    labels,
    orgSlug,
    teamName,
    teamKey,
    scopeId,
    copy,
    onNewTabRequest,
    expandedCell,
    hidesSomething,
  ]);
  return { view, reportBadge };
}

const sameBadge = (a: DocBadge | undefined, b: DocBadge) =>
  a?.count === b.count && a?.severity === b.severity;
