// SPDX-License-Identifier: MIT
/**
 * ⌘P's built-ins: the same rows a tile's + menu offers (Inbox, Notes, Agents, Settings, Machines,
 * Docs and the installed apps' tiles, `builtInTileRows`), as quick-open items ranked with the
 * files. A pick opens one in the focused tile, or with ⌥ as a new group beside it; a peek shows
 * a built-in page or the Inbox in the quick view, and opens the rest.
 */
import {
  BookOpen,
  Bot,
  Inbox,
  LayoutGrid,
  Monitor,
  NotebookPen,
  Settings,
  type LucideIcon,
} from "lucide-react";

import { parseTeamKey } from "@/shared/lib/team-key";

import type { QuickPickerItem, QuickPickHow } from "../components/quick-open-dialog";
import { useInstalledAppTiles } from "./installed-app-tiles";
import { canPeekTileKey, peek as peekTarget } from "./quick-view-store";
import { builtInTileRows, type NewTabRow } from "./tile-new-tab-rows";

/** A built-in's item id, apart from the file paths that are the other items' ids. */
const PREFIX = "builtin:";

const ICONS: Record<string, LucideIcon> = {
  Inbox,
  Notes: NotebookPen,
  Agents: Bot,
  Settings,
  Machines: Monitor,
  Docs: BookOpen,
};

export function isBuiltInItem(id: string): boolean {
  return id.startsWith(PREFIX);
}

const idOf = (row: NewTabRow) => PREFIX + (row.id ?? row.label);

/** ⌘P's built-in items for `teamKey`'s tiles, how to open one, and how to look at one in the
 *  quick view first (one with no peek opens). */
export function useQuickOpenBuiltIns(teamKey: string): {
  items: QuickPickerItem[];
  pick: (id: string, how: QuickPickHow) => boolean;
  peek: (id: string) => boolean;
} {
  const apps = useInstalledAppTiles(teamKey);
  const rows = builtInTileRows(teamKey, null, parseTeamKey(teamKey).orgSlug, apps);
  const rowOf = (id: string) => rows.find((r) => idOf(r) === id);
  const pick = (id: string, how: QuickPickHow) => {
    const row = rowOf(id);
    if (!row || row.disabled || typeof row.pick !== "function") return false;
    if (how.alt && row.pickNew) row.pickNew();
    else row.pick();
    return true;
  };
  return {
    items: rows.map((row) => ({
      id: idOf(row),
      label: row.label,
      sublabel: "Built-in",
      icon: ICONS[row.label] ?? LayoutGrid,
    })),
    pick,
    peek: (id) => {
      const row = rowOf(id);
      if (!row?.tileKey || row.disabled || !canPeekTileKey(row.tileKey))
        return pick(id, { alt: false });
      peekTarget({ kind: "tile", key: row.tileKey, label: row.label });
      return true;
    },
  };
}
