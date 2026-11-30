// SPDX-License-Identifier: MIT
/**
 * The move rows of a tile tab's menu: Split Right, Split Down and Move to ▸, whose rows are every
 * other tile by name and a new tile on each side (`moveRowsOf`). A row the ⌥⇧⌘+arrow keys also
 * do shows that key, drawn after its label and announced with `aria-keyshortcuts`. Each row runs
 * its move through `tile-menu-moves.ts`.
 */
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import {
  moveRowsOf,
  moveTileTab,
  splitTileTab,
  type MoveWhat,
} from "@/features/viewer/lib/tile-menu-moves";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import type { TileDirection } from "@/shared/tiling/tile-keys";

interface MoveMenuProps {
  teamKey: string;
  /** The tile the menu is for. */
  cell: string;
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
            onSelect={() => moveTileTab(teamKey, cell, what.key, row.to)}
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

function MoveToSub(props: MoveMenuProps & { what: MoveWhat }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
      <DropdownMenuSubContent data-tile-move-menu="">
        <MoveToRows {...props} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** A tab's move rows: Split Right, Split Down and Move to ▸. Never the Pinned edge row: a tab is
 *  not a tile. */
export function TabMoveItems({ teamKey, cell, tabKey }: MoveMenuProps & { tabKey: string }) {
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
      <MoveToSub teamKey={teamKey} cell={cell} what={{ kind: "tab", key: tabKey }} />
    </>
  );
}
