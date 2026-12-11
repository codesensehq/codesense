// SPDX-License-Identifier: MIT
/**
 * ⌘P's built-ins: the same rows a tile's + menu offers (Inbox, Notes, Agents, Settings, Machines,
 * Docs and the installed apps' tiles, `builtInTileRows`), as quick-open items ranked with the
 * files. A pick opens one in the focused tile, or with ⌥ as a new group beside it.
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

/** ⌘P's built-in items for `teamKey`'s tiles, and how to open one. */
export function useQuickOpenBuiltIns(teamKey: string): {
  items: QuickPickerItem[];
  pick: (id: string, how: QuickPickHow) => boolean;
} {
  const apps = useInstalledAppTiles(teamKey);
  const rows = builtInTileRows(teamKey, null, parseTeamKey(teamKey).orgSlug, apps);
  return {
    items: rows.map((row) => ({
      id: idOf(row),
      label: row.label,
      sublabel: "Built-in",
      icon: ICONS[row.label] ?? LayoutGrid,
    })),
    pick: (id, how) => {
      const row = rows.find((r) => idOf(r) === id);
      if (!row || row.disabled || typeof row.pick !== "function") return false;
      if (how.alt && row.pickNew) row.pickNew();
      else row.pick();
      return true;
    },
  };
}
