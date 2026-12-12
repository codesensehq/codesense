// SPDX-License-Identifier: MIT
/**
 * The move rows of a tile tab's menu and of a tile's ⋯ menu. A tab's are Split Right, Split Down
 * and Move to ▸; a tile's are Move to ▸ for the whole tile, then the Pinned edge row while a pin
 * slot is registered (never on a tab's menu: a tab is not a tile). Move to ▸ lists every other
 * tile by name and a new tile on each side (`moveRowsOf`). A tile's Move group ▸ moves it left,
 * right, up or down with its ⌃⌥⌘+arrow (`moveGroup`), with the window-manager note directly under
 * it, then Even out sizes, which the workspace's menu also has (`EvenOutItem`), then Close tile. A tab's menu also
 * has Expand, Full width and Full height for its tile. A row the ⌥⇧⌘+arrow keys also do
 * shows that key, drawn after its label and announced with `aria-keyshortcuts`. Each row runs its
 * move through `tile-menu-moves.ts`. A file's tab menu ends its moves with Move to New Window
 * (a shell's and an agent's show it disabled: a terminal doesn't move to a window yet). A
 * shell's or an agent's tab menu also has Rename…, which edits
 * its name in place (`tile-tab-rename.ts`).
 *
 * The rows act on the tree that holds the tile (`scopeHoldingCell`): the team's foreground, or the
 * own tree of a workspace a slot area shows. In such a tree the rows that would act on the
 * foreground or the window instead (Move to New Window, a whole tile's window rows, Pinned edge)
 * are not drawn.
 */
import { useEffect, useId, useState, type ReactNode } from "react";

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { pinEdgeSlot } from "@/features/viewer/lib/pin-edge-slot";
import { groupRequestIdOf, useGroupLocked } from "@/features/viewer/lib/tile-group-names";
import { requestTabRename } from "@/features/viewer/lib/terminal-tab-keys";
import {
  canMoveGroup,
  canSpanGroup,
  closeTileIn,
  evenOutTiles,
  groupNameOfTile,
  setGroupLocked,
  moveGroup,
  spanGroup,
  toggleTileExpand,
  undoTileLayout,
  workspaceLeavesOf,
} from "@/features/viewer/lib/tile-key-actions";
import { scopeHoldingCell } from "@/features/viewer/lib/tile-scope";
import { canRenameTileTab } from "@/features/viewer/lib/tile-tab-rename";
import {
  moveRowsOf,
  moveTileTab,
  moveTileToWindowRow,
  moveWholeTile,
  pinKeyOf,
  pinTileToEdge,
  splitTileTab,
  windowMoveRowsOf,
  type MoveWhat,
  type WindowMoveRow,
} from "@/features/viewer/lib/tile-menu-moves";
import { logger } from "@/shared/lib/logger";
import { isWorkspaceKey } from "@/shared/lib/workspace-key";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import {
  MOVE_TO_NEW_WINDOW,
  moveItemToNewWindow,
  moveRefusal,
} from "@/shared/windows/move-commands";
import { itemKeyOfTileTab } from "@/shared/windows/tile-tab-item";
import { NOT_REHYDRATABLE_TEXT } from "@/shared/windows/rehydratable";
import {
  ariaKeyshortcuts,
  ctrlCmdChordsFire,
  formatKeystrokeDisplay,
  formatModifiersDisplay,
} from "@/shared/lib/shortcuts/keystroke";
import { useNotFound } from "@/shared/stores/not-found-store";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { tileViewOf, useTileExpand } from "@/shared/stores/tile-expand";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { TileDirection } from "@/shared/tiling/tile-keys";
import type { TileViewMode } from "@/shared/tiling/tile-view-zoom";

interface MoveMenuProps {
  /** The scope whose tree holds the tile: a team key, or the key of a workspace a slot area
   *  shows (the menus' entry points resolve it). */
  teamKey: string;
  /** The tile the menu is for. */
  cell: string;
}

/** The scope whose tree holds `teamKey`'s tile `cell`: the team's, or a shown workspace's. */
function useScopeHolding(teamKey: string, cell: string): string {
  return useViewerStore((s) => scopeHoldingCell(s, teamKey, cell));
}

/** The ⌥⇧⌘+arrow keys as bound now, by direction. */
function useMoveKeys(): Record<TileDirection, string> {
  return {
    left: useEffectiveShortcut("viewer.move-tab-left"),
    right: useEffectiveShortcut("viewer.move-tab-right"),
    up: useEffectiveShortcut("viewer.move-tab-up"),
    down: useEffectiveShortcut("viewer.move-tab-down"),
  };
}

/** The ⌃⌥⌘+arrow keys as bound now, by direction. */
function useGroupMoveKeys(): Record<TileDirection, string> {
  return {
    left: useEffectiveShortcut("viewer.move-tile-group-left"),
    right: useEffectiveShortcut("viewer.move-tile-group-right"),
    up: useEffectiveShortcut("viewer.move-tile-group-up"),
    down: useEffectiveShortcut("viewer.move-tile-group-down"),
  };
}

/** A menu row's key, drawn after its label and announced with `aria-keyshortcuts`. */
function KeyedItem({
  keystroke,
  onSelect,
  children,
}: {
  keystroke: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenuItem
      aria-keyshortcuts={keystroke ? ariaKeyshortcuts(keystroke) : undefined}
      onSelect={onSelect}
    >
      {children}
      {keystroke && (
        <DropdownMenuShortcut aria-hidden>{formatKeystrokeDisplay(keystroke)}</DropdownMenuShortcut>
      )}
    </DropdownMenuItem>
  );
}

/** The ⌃⌘+arrow keys as bound now, by direction. */
function useGroupSpanKeys(): Record<TileDirection, string> {
  return {
    left: useEffectiveShortcut("viewer.span-tile-group-left"),
    right: useEffectiveShortcut("viewer.span-tile-group-right"),
    up: useEffectiveShortcut("viewer.span-tile-group-up"),
    down: useEffectiveShortcut("viewer.span-tile-group-down"),
  };
}

/** Why a ⌃⌥⌘ key may not reach the app, shown directly under Move group ▸ where the keys fire
 *  (macOS). */
export function groupKeysNote(): string | null {
  if (!ctrlCmdChordsFire()) return null;
  const chord = formatModifiersDisplay({ ctrl: true, cmdOrCtrl: true, alt: true, shift: false });
  return `${chord} chords may be taken by window-manager apps (e.g. Rectangle); rebindable in Settings › Shortcuts`;
}

const GROUP_MOVES: ReadonlyArray<{ way: TileDirection; label: string }> = [
  { way: "left", label: "Left" },
  { way: "right", label: "Right" },
  { way: "up", label: "Up" },
  { way: "down", label: "Down" },
];

/** The rows of Move group ▸ for `cell`: each way, with its ⌃⌥⌘+arrow, disabled where the group
 *  can't move. */
export function MoveGroupRows({ teamKey, cell }: MoveMenuProps) {
  const keys = useGroupMoveKeys();
  return (
    <>
      {GROUP_MOVES.map(({ way, label }) =>
        canMoveGroup(teamKey, cell, way) ? (
          <KeyedItem key={way} keystroke={keys[way]} onSelect={() => moveGroup(teamKey, cell, way)}>
            {label}
          </KeyedItem>
        ) : (
          <DropdownMenuItem key={way} disabled>
            {label}
          </DropdownMenuItem>
        ),
      )}
    </>
  );
}

/** The rows of Span ▸ for `cell`: each way, with its ⌃⌘+arrow, disabled where the group has
 *  nothing to span into or give back. */
export function SpanGroupRows({ teamKey, cell }: MoveMenuProps) {
  const keys = useGroupSpanKeys();
  return (
    <>
      {GROUP_MOVES.map(({ way, label }) =>
        canSpanGroup(teamKey, cell, way) ? (
          <KeyedItem key={way} keystroke={keys[way]} onSelect={() => spanGroup(teamKey, cell, way)}>
            {label}
          </KeyedItem>
        ) : (
          <DropdownMenuItem key={way} disabled>
            {label}
          </DropdownMenuItem>
        ),
      )}
    </>
  );
}

/** Span ▸ for `cell`. Disabled with nothing to span into. */
function SpanGroupSub({ teamKey, cell }: MoveMenuProps) {
  const stuck = GROUP_MOVES.every(({ way }) => !canSpanGroup(teamKey, cell, way));
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={stuck}>Span</DropdownMenuSubTrigger>
      <DropdownMenuSubContent data-tile-group-span-menu="">
        <SpanGroupRows teamKey={teamKey} cell={cell} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** Move group ▸ for `cell` and the note under it. Disabled with nowhere to move. */
function MoveGroupSub({ teamKey, cell }: MoveMenuProps) {
  const id = useId();
  const stuck = GROUP_MOVES.every(({ way }) => !canMoveGroup(teamKey, cell, way));
  const note = groupKeysNote();
  return (
    <>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={stuck} aria-describedby={note ? id : undefined}>
          Move group
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent data-tile-group-move-menu="">
          <MoveGroupRows teamKey={teamKey} cell={cell} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {note && (
        <p id={id} className="max-w-64 px-2 pb-1 text-xs text-muted-foreground">
          {note}
        </p>
      )}
    </>
  );
}

/** Even out sizes, with its key (⌥⌘=): every tile of `teamKey`'s workspace evens out, as the key
 *  does. The tile ⋯ menu and the workspace's menu both show it. */
export function EvenOutItem({ teamKey }: { teamKey: string }) {
  const key = useEffectiveShortcut("viewer.even-out-tiles");
  return (
    <KeyedItem keystroke={key} onSelect={() => evenOutTiles(teamKey)}>
      Even out sizes
    </KeyedItem>
  );
}

/** The rows of Move to ▸ for `what` in `cell`. */
export function MoveToRows({ teamKey, cell, what }: MoveMenuProps & { what: MoveWhat }) {
  const keys = useMoveKeys();
  return (
    <>
      {moveRowsOf(teamKey, cell, what).map((row) => {
        const key = row.key ? keys[row.key] : "";
        return (
          <DropdownMenuItem
            key={row.label}
            disabled={row.disabled}
            aria-keyshortcuts={key ? ariaKeyshortcuts(key) : undefined}
            onSelect={() =>
              what.kind === "tab"
                ? moveTileTab(teamKey, cell, what.key, row.to)
                : moveWholeTile(teamKey, cell, row.to)
            }
          >
            {row.label}
            {key && (
              <DropdownMenuShortcut aria-hidden>{formatKeystrokeDisplay(key)}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
        );
      })}
    </>
  );
}

/** The Window ‹n›: ‹title› rows of a whole tile's Move to ▸, below its tile rows: the other windows
 *  of the tile's context repo, read when the submenu opens (it mounts then). A workspace moves
 *  with Open in New Window, so it has none. */
function WindowMoveRows({ teamKey, cell }: MoveMenuProps) {
  const [rows, setRows] = useState<readonly WindowMoveRow[]>([]);
  useEffect(() => {
    let live = true;
    windowMoveRowsOf(teamKey)
      .then((read) => live && setRows(read))
      .catch((e: unknown) => logger.warn("windows", `move targets not read: ${String(e)}`));
    return () => {
      live = false;
    };
  }, [teamKey]);
  if (rows.length === 0 || workspaceLeavesOf(teamKey).has(cell)) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {rows.map((row) => (
        <DropdownMenuItem
          key={row.windowLabel}
          onSelect={() => void moveTileToWindowRow(teamKey, cell, row)}
        >
          {row.label}
        </DropdownMenuItem>
      ))}
    </>
  );
}

function MoveToSub(props: MoveMenuProps & { what: MoveWhat }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
      <DropdownMenuSubContent data-tile-move-menu="">
        <MoveToRows {...props} />
        {props.what.kind === "tile" && !isWorkspaceKey(props.teamKey) && (
          <WindowMoveRows teamKey={props.teamKey} cell={props.cell} />
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

const VIEW_ROWS: ReadonlyArray<{ mode: TileViewMode; label: string; action: string }> = [
  { mode: "fill", label: "Expand", action: "viewer.toggle-terminal-zoom" },
  { mode: "width", label: "Full width", action: "viewer.full-width-tile-right" },
  { mode: "height", label: "Full height", action: "viewer.full-height-tile-down" },
];

/** Expand, Full width or Full height for `cell`, with its key; the one `cell` is in now reads
 *  Restore the layout, the way back. */
function ViewItem({ teamKey, cell, row }: MoveMenuProps & { row: (typeof VIEW_ROWS)[number] }) {
  const key = useEffectiveShortcut(row.action);
  const on = useTileExpand((s) => {
    const view = tileViewOf(s.byTeam, teamKey);
    return view?.cell === cell && view.mode === row.mode;
  });
  return (
    <KeyedItem keystroke={key} onSelect={() => toggleTileExpand(teamKey, cell, row.mode)}>
      {on ? "Restore the layout" : row.label}
    </KeyedItem>
  );
}

/** A tab's move rows: Split Right, Split Down, Expand, Full width, Full height, Move to ▸ and
 *  Move to New Window. Never the Pinned edge row: a tab is not a tile. */
export function TabMoveItems({ teamKey: team, cell, tabKey }: MoveMenuProps & { tabKey: string }) {
  const teamKey = useScopeHolding(team, cell);
  const rows = moveRowsOf(teamKey, cell, { kind: "tab", key: tabKey });
  // A split that changes nothing (a one-tab tile's own tab) is disabled, as its Move to row is.
  const stays = (side: "right" | "bottom") =>
    rows.find((row) => row.to.tileId === cell && row.to.side === side)?.disabled ?? false;
  return (
    <>
      <DropdownMenuItem
        disabled={stays("right")}
        onSelect={() => splitTileTab(teamKey, cell, tabKey, "right")}
      >
        Split Right
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={stays("bottom")}
        onSelect={() => splitTileTab(teamKey, cell, tabKey, "down")}
      >
        Split Down
      </DropdownMenuItem>
      {/* A workspace never expands, so its tabs offer no view rows. */}
      {!workspaceLeavesOf(teamKey).has(cell) &&
        VIEW_ROWS.map((row) => <ViewItem key={row.mode} teamKey={teamKey} cell={cell} row={row} />)}
      <MoveToSub teamKey={teamKey} cell={cell} what={{ kind: "tab", key: tabKey }} />
      {teamKey === team && <MoveToNewWindowItem teamKey={teamKey} tabKey={tabKey} />}
    </>
  );
}

const MOVES_WITH_WORKSPACE_TEXT =
  "Agents and terminals move with their workspace (Open in New Window on the workspace)";

/** Why a tab whose file is gone can't move to a window. */
const NOT_FOUND_MOVE_TEXT = "Its file is gone: nothing to move";

/** Move to New Window for a file's tab; a shell's or an agent's shows it disabled, with why.
 *  Nothing for any other kind. A file that can't move now (an unsaved edit) shows it disabled,
 *  with the refusal's text, and so does one whose file is gone (its tile reads Not found). */
function MoveToNewWindowItem({ teamKey, tabKey }: { teamKey: string; tabKey: string }) {
  const id = useId();
  const gone = useNotFound(tabKey) !== undefined;
  const kind = tileRefOfKey(tabKey)?.kind;
  if (kind !== "file" && kind !== "agent" && kind !== "shell") return null;
  const item = kind === "file" && !gone ? itemKeyOfTileTab(teamKey, tabKey) : null;
  const refusal =
    kind !== "file"
      ? MOVES_WITH_WORKSPACE_TEXT
      : gone
        ? NOT_FOUND_MOVE_TEXT
        : item
          ? moveRefusal(item)
          : NOT_REHYDRATABLE_TEXT;
  return (
    <DropdownMenuItem
      disabled={refusal !== null}
      aria-labelledby={`${id}-name`}
      aria-describedby={refusal ? `${id}-text` : undefined}
      className={refusal ? "flex-col items-start gap-0.5" : undefined}
      onSelect={() => item && void moveItemToNewWindow(item)}
    >
      <span id={`${id}-name`}>{MOVE_TO_NEW_WINDOW}</span>
      {refusal && (
        <span id={`${id}-text`} className="line-clamp-2 max-w-64 text-xs text-muted-foreground">
          {refusal}
        </span>
      )}
    </DropdownMenuItem>
  );
}

/** The Pinned edge row: its name is its first line, its second line (the slot's text, read
 *  before any click) its description. With the bar full, at its most pins, the row says so and
 *  pins nothing. */
function PinnedEdgeItem({ teamKey, cell }: MoveMenuProps) {
  const id = useId();
  const slot = pinEdgeSlot();
  const key = pinKeyOf(teamKey, cell);
  if (!slot || key === null) return null;
  const { explanation, hint, full } = slot.row(key);
  return (
    <DropdownMenuItem
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-text`}
      disabled={full}
      className="flex-col items-start gap-0.5"
      onSelect={() => void pinTileToEdge(teamKey, cell)}
    >
      <span id={`${id}-name`}>Pinned edge</span>
      <span
        id={`${id}-text`}
        className={`line-clamp-2 max-w-64 text-xs ${full ? "text-foreground" : "text-muted-foreground"}`}
      >
        {full ? (hint ?? explanation) : explanation}
      </span>
    </DropdownMenuItem>
  );
}

/** Close tile, with its key (⌥⇧⌘W): every tab of `cell` closes after one ask, and the tile
 *  beside takes its space. */
function CloseTileItem({ teamKey, cell }: MoveMenuProps) {
  const key = useEffectiveShortcut("viewer.close-tile");
  return (
    <KeyedItem keystroke={key} onSelect={() => void closeTileIn(teamKey, cell)}>
      Close tile
    </KeyedItem>
  );
}

/** Undo layout change, with its key (⌥⌘Z): the scope's last layout step, by whoever made it. No
 *  status line offers it any more (SV-TW-331), so the group's ⋯ names it. */
export function UndoLayoutItem({ teamKey }: { teamKey: string }) {
  const key = useEffectiveShortcut("viewer.undo-tile-layout");
  return (
    <KeyedItem keystroke={key} onSelect={() => void undoTileLayout(teamKey)}>
      Undo layout change
    </KeyedItem>
  );
}

/** Rename group…: the group's name edits in place in its tab bar. Not on a workspace's tile,
 *  which has no group name. */
function RenameGroupItem({ teamKey, cell }: MoveMenuProps) {
  if (groupNameOfTile(teamKey, cell) === null) return null;
  return (
    <DropdownMenuItem onSelect={() => requestTabRename(groupRequestIdOf(cell))}>
      Rename group…
    </DropdownMenuItem>
  );
}

/** Lock group / Unlock group: the person's own lock, which keeps the group from closing, moving
 *  whole or renaming until they unlock it. Its tabs still come and go. */
function LockGroupItem({ teamKey, cell, locked }: MoveMenuProps & { locked: boolean }) {
  if (groupNameOfTile(teamKey, cell) === null) return null;
  return (
    <DropdownMenuItem onSelect={() => setGroupLocked(teamKey, cell, !locked)}>
      {locked ? "Unlock group" : "Lock group"}
    </DropdownMenuItem>
  );
}

/** A tile's ⋯ move rows: Rename group…, first, then Move to ▸ for the whole tile, Move group ▸ and its note, Span ▸, Even out
 *  sizes, Undo layout change, Lock group, Close tile, then the Pinned edge row, last, while a pin slot is registered and
 *  the tile has one tab. A locked group offers none of the rows its lock refuses: no rename, whole move or close. */
export function TileMoveItems({ teamKey: team, cell }: MoveMenuProps) {
  const teamKey = useScopeHolding(team, cell);
  const locked = useGroupLocked(teamKey, cell);
  const pins = teamKey === team && pinEdgeSlot() !== null && pinKeyOf(teamKey, cell) !== null;
  return (
    <>
      {!locked && <RenameGroupItem teamKey={teamKey} cell={cell} />}
      {!locked && <MoveToSub teamKey={teamKey} cell={cell} what={{ kind: "tile" }} />}
      {!locked && <MoveGroupSub teamKey={teamKey} cell={cell} />}
      <SpanGroupSub teamKey={teamKey} cell={cell} />
      <EvenOutItem teamKey={teamKey} />
      <UndoLayoutItem teamKey={teamKey} />
      <LockGroupItem teamKey={teamKey} cell={cell} locked={locked} />
      {!locked && <CloseTileItem teamKey={teamKey} cell={cell} />}
      {pins && (
        <>
          <DropdownMenuSeparator />
          <PinnedEdgeItem teamKey={teamKey} cell={cell} />
        </>
      )}
    </>
  );
}

/** A shell's or an agent's tab menu row Rename…, with its key (F2): the tab's name edits in place
 *  in its bar. Nothing for any other kind. */
export function TileTabRenameItem({ tabKey }: { tabKey: string }) {
  const key = useEffectiveShortcut("viewer.rename-terminal-tab");
  if (!canRenameTileTab(tabKey)) return null;
  return (
    <DropdownMenuItem
      aria-keyshortcuts={key ? ariaKeyshortcuts(key) : undefined}
      onSelect={() => requestTabRename(tabKey)}
    >
      Rename…
      {key && (
        <DropdownMenuShortcut aria-hidden>{formatKeystrokeDisplay(key)}</DropdownMenuShortcut>
      )}
    </DropdownMenuItem>
  );
}
