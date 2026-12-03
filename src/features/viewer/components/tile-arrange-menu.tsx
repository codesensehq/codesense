// SPDX-License-Identifier: MIT
/**
 * Arrange ▾, with tiles on: lays out the workspace's tiles Side by side, Stacked or as a Grid,
 * each keeping its tabs, or evens out their sizes keeping the layout. Each pick is one undo step
 * (`arrangeTiles`, `evenOutTiles`). The button names the layout the tiles show, read from the
 * tree itself (`presetOfTree`), so a drag or a resize since reads Custom, and an undo reads what
 * it put back. ⌘⇧L steps through the three layouts (`cycleTileArrangement`); the menu heads its
 * layouts with that key, and the button announces it. Shown while the workspace holds two tiles or
 * more.
 */
import { ChevronDown, Columns2, LayoutGrid, LayoutPanelLeft, Rows2 } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CHROME_ICON } from "@/shared/components/chrome-control";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds, presetOfTree, type LayoutPreset } from "@/shared/tiling/mosaic-tree";

import { arrangeTiles } from "../lib/tile-key-actions";
import { EvenOutItem } from "./tile-move-menu";

const ARRANGEMENTS: ReadonlyArray<{
  preset: LayoutPreset;
  label: string;
  Icon: typeof Columns2;
}> = [
  { preset: "columns", label: "Side by side", Icon: Columns2 },
  { preset: "rows", label: "Stacked", Icon: Rows2 },
  { preset: "grid", label: "Grid", Icon: LayoutGrid },
];

export function TileArrangeMenu({ teamKey, side }: { teamKey: string; side: "top" | "bottom" }) {
  const tree = useViewerStore((s) => selectForegroundTileRoot(s, teamKey));
  const cycleKey = useEffectiveShortcut("viewer.cycle-foreground-layout");
  if (!tree || leafWorkspaceIds(tree).length < 2) return null;
  const current = presetOfTree(tree);
  const shown = ARRANGEMENTS.find((a) => a.preset === current);
  const label = shown?.label ?? "Custom";
  const Icon = shown?.Icon ?? LayoutPanelLeft;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="tile-arrange"
          aria-keyshortcuts={cycleKey ? ariaKeyshortcuts(cycleKey) : undefined}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/10 data-[state=open]:text-foreground"
        >
          <Icon {...CHROME_ICON} aria-hidden="true" />
          <span data-testid="tile-arrange-label">Arrange: {label}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align="end">
        <DropdownMenuLabel className="flex items-center">
          Layout
          {cycleKey && (
            <DropdownMenuShortcut data-testid="tile-arrange-key">
              {formatKeystrokeDisplay(cycleKey)}
            </DropdownMenuShortcut>
          )}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(value) => arrangeTiles(value as LayoutPreset, teamKey)}
        >
          {ARRANGEMENTS.map(({ preset, label: name, Icon: ItemIcon }) => (
            <DropdownMenuRadioItem key={preset} value={preset}>
              <ItemIcon {...CHROME_ICON} aria-hidden="true" />
              {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <EvenOutItem teamKey={teamKey} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
