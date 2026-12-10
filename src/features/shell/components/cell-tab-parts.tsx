// SPDX-License-Identifier: MIT
/**
 * The parts of a tile's tab bar each kind adds beyond its tab: a diff's worktree picker, ‹ › and
 * ⋯ items, an agent's Chat | CLI switch and ⋯ items, a markdown file's Edit (Unsaved and Done
 * while it edits), a file's ⋯ items, and an HTML file's source. The window's cell
 * tabs hand them to the bar by key. In an XS tile a diff's ‹ › fold into its ⋯, first; the picker
 * keeps its place. A tile's + New tab menu comes from here too.
 */
import { useId, type ReactNode } from "react";

import { AgentTileMenu, AgentTileSwitch } from "@/features/viewer/components/agent-tile-parts";
import { diffNavigatorOf } from "@/features/viewer/components/diff-tile-body";
import { FileAppControls } from "@/features/viewer/components/file-app-controls";
import type { FileCopy } from "@/features/viewer/lib/tile-file-edit";
import { FileTabMenu } from "@/features/viewer/components/file-tab-menu";
import {
  diffKeyOfRow,
  DiffNavControls,
  DiffTabMenu,
  DiffWorktreePicker,
  useDiffWorktrees,
} from "@/features/viewer/components/tile-tab-faces";
import { TileNewTabMenu } from "@/features/viewer/components/tile-new-tab-menu";
import {
  TabMoveItems,
  TileMoveItems,
  TileTabRenameItem,
} from "@/features/viewer/components/tile-move-menu";
import { canRenameTileTab } from "@/features/viewer/lib/tile-tab-rename";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { reloadAppTile } from "@/features/viewer/lib/app-tile-title";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import {
  refreshDiffTile,
  setDiffTilePrefs,
  useDiffTilePrefs,
} from "@/features/viewer/lib/diff-tile-prefs";
import { workspaceLeavesOf } from "@/features/viewer/lib/tile-key-actions";
import { scopeHoldingCell } from "@/features/viewer/lib/tile-scope";
import { newTerminalTab } from "@/features/viewer/lib/terminal-tab-keys";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { globalOnlyReason, tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { sendRefusalOf } from "../file-area/file-area-send";
import { moveTabIntoFileArea } from "./tile-drop-handler";
import { useTileSizeClass } from "@/shared/tiling/use-tile-size-class";

/** A diff's picker and ‹ ›. Picking a worktree shows its diff in this tab's place. */
function DiffTabControls({ tileKey, onPick }: { tileKey: string; onPick(key: string): void }) {
  const rows = useDiffWorktrees();
  const picked = rows.find((row) => diffKeyOfRow(row) === tileKey);
  const { xs } = useTileSizeClass();
  return (
    <>
      <DiffWorktreePicker rows={rows} picked={picked} onPick={(row) => onPick(diffKeyOfRow(row))} />
      {!xs && (
        <DiffNavControls
          onPrev={() => diffNavigatorOf(tileKey)?.prev()}
          onNext={() => diffNavigatorOf(tileKey)?.next()}
        />
      )}
    </>
  );
}

/** The diff's view rows: Inline or Split, Wrap long lines, Refresh. */
function DiffViewItems({ tileKey }: { tileKey: string }) {
  const prefs = useDiffTilePrefs(tileKey);
  return (
    <>
      <DropdownMenuCheckboxItem
        checked={prefs.inline}
        onSelect={() => setDiffTilePrefs(tileKey, { inline: true })}
      >
        Inline
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem
        checked={!prefs.inline}
        onSelect={() => setDiffTilePrefs(tileKey, { inline: false })}
      >
        Split
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem
        checked={prefs.wrap}
        onSelect={() => setDiffTilePrefs(tileKey, { wrap: !prefs.wrap })}
      >
        Wrap long lines
      </DropdownMenuCheckboxItem>
      <DropdownMenuItem onSelect={() => refreshDiffTile(tileKey)}>Refresh</DropdownMenuItem>
    </>
  );
}

function DiffTabMenuOf({ tileKey }: { tileKey: string }) {
  const rows = useDiffWorktrees();
  const { xs } = useTileSizeClass();
  return (
    <>
      {xs && (
        <>
          <DropdownMenuItem onSelect={() => diffNavigatorOf(tileKey)?.prev()}>
            Previous change
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => diffNavigatorOf(tileKey)?.next()}>
            Next change
          </DropdownMenuItem>
        </>
      )}
      <DiffViewItems tileKey={tileKey} />
      <DropdownMenuSeparator />
      <DiffTabMenu row={rows.find((row) => diffKeyOfRow(row) === tileKey)} />
    </>
  );
}

/** The active tab's controls; `replace` puts another key in its place. */
export function controlsOfTab(key: string, replace: (to: string) => void): ReactNode {
  switch (tileRefOfKey(key)?.kind) {
    case "diff":
      return <DiffTabControls tileKey={key} onPick={replace} />;
    case "agent":
      return <AgentTileSwitch tileKey={key} />;
    case "file":
    case "path":
      return <FileAppControls tileKey={key} />;
    default:
      return undefined;
  }
}

/** A tab's ⋯ and right-click items: a diff's, for its worktree; an agent's, in `teamKey`'s
 *  tiles; a file's. */
export function menuOfTab(key: string, teamKey: string, copy: FileCopy = "tiles"): ReactNode {
  switch (tileRefOfKey(key)?.kind) {
    case "diff":
      return <DiffTabMenuOf tileKey={key} />;
    case "agent":
      return <AgentTileMenu tileKey={key} teamKey={teamKey} />;
    case "file":
    case "path":
      return <FileTabMenu tileKey={key} copy={copy} />;
    case "app":
      return (
        <DropdownMenuItem data-app-tile-reload="" onSelect={() => reloadAppTile(key)}>
          Reload
          <DropdownMenuShortcut>{formatKeystrokeDisplay("CmdOrCtrl+R")}</DropdownMenuShortcut>
        </DropdownMenuItem>
      );
    default:
      return undefined;
  }
}

/** Move to file area for the tab `tabKey` of `cell`, in the menus of a file's or an agent's tab: it
 *  does what a drop on the file area's strip or closed band does. A page that belongs to the whole
 *  app shows it disabled with why, as Send does. Nothing for any other kind. */
function MoveToFileAreaItem({
  teamKey: team,
  cell,
  tabKey,
}: {
  teamKey: string;
  cell: string;
  tabKey: string;
}) {
  const id = useId();
  const teamKey = useViewerStore((s) => scopeHoldingCell(s, team, cell));
  const kind = tileRefOfKey(tabKey)?.kind;
  const refusal = sendRefusalOf(tabKey);
  if (kind !== "file" && kind !== "agent" && !globalOnlyReason(tabKey)) return null;
  if (workspaceLeavesOf(teamKey).has(cell)) return null;
  if (refusal) {
    return (
      <DropdownMenuItem
        aria-disabled="true"
        aria-describedby={`${id}-reason`}
        data-move-to-area-refused=""
        className="flex-wrap opacity-60"
        onSelect={(e) => e.preventDefault()}
      >
        Move to file area
        <span id={`${id}-reason`} className="basis-full max-w-64 text-xs text-muted-foreground">
          {refusal}
        </span>
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem onSelect={() => moveTabIntoFileArea(teamKey, cell, tabKey)}>
      Move to file area
    </DropdownMenuItem>
  );
}

/** A tab's right-click menu in `teamKey`'s tiles: its moves (Split Right, Split Down, Move to ▸),
 *  Rename… for a shell or an agent, then its kind's own items. */
export function tabMenuOf(teamKey: string | null, cell: string, key: string): ReactNode {
  const own = menuOfTab(key, teamKey ?? "");
  if (!teamKey) return own;
  return (
    <>
      <TabMoveItems teamKey={teamKey} cell={cell} tabKey={key} />
      <MoveToFileAreaItem teamKey={teamKey} cell={cell} tabKey={key} />
      {canRenameTileTab(key) && (
        <>
          <DropdownMenuSeparator />
          <TileTabRenameItem tabKey={key} />
        </>
      )}
      {own && (
        <>
          <DropdownMenuSeparator />
          {own}
        </>
      )}
    </>
  );
}

/** A tile's ⋯ menu in `teamKey`'s tiles: its shown tab's kind items (`active`), then Move to ▸
 *  for the whole tile and the Pinned edge row. A tab's moves are on its right-click menu. */
export function tileMenuOf(teamKey: string | null, cell: string, active: string): ReactNode {
  const own = menuOfTab(active, teamKey ?? "");
  if (!teamKey) return own;
  return (
    <>
      {own && (
        <>
          {own}
          <DropdownMenuSeparator />
        </>
      )}
      <MoveToFileAreaItem teamKey={teamKey} cell={cell} tabKey={active} />
      <TileMoveItems teamKey={teamKey} cell={cell} />
    </>
  );
}

/** A tile's + New tab menu: what opens as a tab there, in the tree of `scopeId` (the team's
 *  unless a shown workspace's); a pick calls `close`. A tile in a workspace's tree is that
 *  workspace's, so its menu adds Party. None with no team. */
export function newTabMenuOf(
  teamKey: string | null,
  cell: string,
  close: () => void,
  scopeId: string = teamKey ?? "",
): ReactNode {
  return teamKey ? (
    <ScopedNewTabMenu teamKey={teamKey} scopeId={scopeId} cell={cell} onDone={close} />
  ) : null;
}

function ScopedNewTabMenu({
  teamKey,
  scopeId,
  cell,
  onDone,
}: {
  teamKey: string;
  scopeId: string;
  cell: string;
  onDone(): void;
}) {
  // The workspace whose tree this is; the team's own tree has none.
  const workspace = useViewerStore((s) =>
    scopeId === teamKey
      ? undefined
      : s.workspaces[teamKey]?.find((w) => workspaceKey(teamKey, w) === scopeId),
  );
  // Its terminal starts in the workspace itself: the tree is the workspace's, and a terminal opens
  // into the team's tiles, so a shell here is a tab of the workspace's own terminals.
  const own = workspace
    ? { workspace, onNewShell: () => void newTerminalTab(teamKey, workspace.id) }
    : undefined;
  return (
    <TileNewTabMenu teamKey={teamKey} scopeId={scopeId} cell={cell} own={own} onDone={onDone} />
  );
}
