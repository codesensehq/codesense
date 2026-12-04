// SPDX-License-Identifier: MIT
/**
 * The parts of a tile's tab bar each kind adds beyond its tab: a diff's worktree picker, ‹ › and
 * ⋯ items, an agent's Chat | CLI switch and ⋯ items, a markdown file's Edit (Unsaved and Done
 * while it edits), a file's ⋯ items, and an HTML file's source. The window's cell
 * tabs hand them to the bar by key. In an XS tile a diff's ‹ › fold into its ⋯, first; the picker
 * keeps its place. A tile's + New tab menu comes from here too.
 */
import type { ReactNode } from "react";

import { AgentTileMenu, AgentTileSwitch } from "@/features/viewer/components/agent-tile-parts";
import { diffNavigatorOf } from "@/features/viewer/components/diff-tile-body";
import { FileTabControls } from "@/features/viewer/components/file-tab-controls";
import { FileTabMenu } from "@/features/viewer/components/file-tab-menu";
import {
  diffKeyOfRow,
  DiffNavControls,
  DiffTabMenu,
  DiffWorktreePicker,
  HtmlSourceIdentity,
  useDiffWorktrees,
} from "@/features/viewer/components/tile-tab-faces";
import { TileNewTabMenu } from "@/features/viewer/components/tile-new-tab-menu";
import {
  TabMoveItems,
  TileMoveItems,
  TileTabRenameItem,
} from "@/features/viewer/components/tile-move-menu";
import { canRenameTileTab } from "@/features/viewer/lib/tile-tab-rename";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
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
      return <FileTabControls tileKey={key} />;
    default:
      return undefined;
  }
}

/** The active tab's identity in the bar: an HTML file's source. */
export function identityOfTab(key: string): ReactNode {
  const ref = tileRefOfKey(key);
  if (ref?.kind !== "file" || !/\.html?$/i.test(ref.path)) return undefined;
  return <HtmlSourceIdentity source={`${ref.team} · ${ref.org}`} />;
}

/** A tab's ⋯ and right-click items: a diff's, for its worktree; an agent's, in `teamKey`'s
 *  tiles; a file's. */
export function menuOfTab(key: string, teamKey: string): ReactNode {
  switch (tileRefOfKey(key)?.kind) {
    case "diff":
      return <DiffTabMenuOf tileKey={key} />;
    case "agent":
      return <AgentTileMenu tileKey={key} teamKey={teamKey} />;
    case "file":
      return <FileTabMenu tileKey={key} />;
    default:
      return undefined;
  }
}

/** A tab's right-click menu in `teamKey`'s tiles: its moves (Split Right, Split Down, Move to ▸),
 *  Rename… for a shell or an agent, then its kind's own items. */
export function tabMenuOf(teamKey: string | null, cell: string, key: string): ReactNode {
  const own = menuOfTab(key, teamKey ?? "");
  if (!teamKey) return own;
  return (
    <>
      <TabMoveItems teamKey={teamKey} cell={cell} tabKey={key} />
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
      <TileMoveItems teamKey={teamKey} cell={cell} />
    </>
  );
}

/** A tile's + New tab menu: what opens as a tab there, in the tree of `scopeId` (the team's
 *  unless a shown workspace's); a pick calls `close`. None with no team. */
export function newTabMenuOf(
  teamKey: string | null,
  cell: string,
  close: () => void,
  scopeId: string = teamKey ?? "",
): ReactNode {
  return teamKey ? (
    <TileNewTabMenu teamKey={teamKey} scopeId={scopeId} cell={cell} onDone={close} />
  ) : null;
}
