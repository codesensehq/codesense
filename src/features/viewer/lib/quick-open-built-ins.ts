// SPDX-License-Identifier: MIT
/**
 * ⌘P's rows beside the files. *Things*: the built-ins a tile's + menu offers (Inbox, Notes, Agents,
 * Settings, Machines, Docs and the installed apps' tiles, `builtInTileRows`), ranked with the
 * files; a peek shows a built-in page or the Inbox in the quick view, and opens the rest. *Apps*:
 * + New Note, + New Terminal and + New Browser tab, which open empty at once and show only while
 * the query names the app ("note", "new term"), first. A pick opens into the focused group; the
 * caller focuses another group first to open it there.
 */
import {
  BookOpen,
  Bot,
  Inbox,
  LayoutGrid,
  Monitor,
  NotebookPen,
  Plus,
  Settings,
  type LucideIcon,
} from "lucide-react";

import { useBrowserEngine } from "@/features/browser/lib/browser-engine";
import { openNewNote } from "@/features/notes/lib/open-note";
import { parseTeamKey } from "@/shared/lib/team-key";

import type { QuickPickerItem } from "../components/quick-open-dialog";
import { useInstalledAppTiles } from "./installed-app-tiles";
import { canPeekTileKey, peek as peekTarget } from "./quick-view-store";
import { actingTabTileOf, openKeyInTiles } from "./tile-key-actions";
import { openNewShellInTile } from "./tile-new-shell";
import { browserRows, builtInTileRows, type NewTabRow } from "./tile-new-tab-rows";

/** These rows' item ids, apart from the file paths that are the other items' ids. */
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

/** Whether `query` names app `name`: the start of its name, or of "new ‹name›", two letters on. */
function namesApp(query: string, name: string): boolean {
  const q = query.toLowerCase();
  const app = name.toLowerCase();
  return q.length >= 2 && (app.startsWith(q) || `new ${app}`.startsWith(q));
}

interface Entry {
  item: QuickPickerItem;
  open(): void;
  /** What its peek shows; unset, a peek opens it. */
  peekKey?: string;
}

/** An app's + New row: first while the query names the app, else not shown. */
function appEntry(name: string, sub: string, open: () => void): Entry {
  return {
    item: {
      id: `${PREFIX}new:${name}`,
      label: `New ${name}`,
      sublabel: sub,
      icon: Plus,
      tier: -1,
      when: (q) => namesApp(q, name),
    },
    open,
  };
}

/** A built-in's row, its pick and its peek. */
function thingEntry(row: NewTabRow): Entry {
  return {
    item: {
      id: PREFIX + (row.id ?? row.label),
      label: row.label,
      sublabel: "Built-in",
      icon: ICONS[row.label] ?? LayoutGrid,
    },
    open: () => {
      if (typeof row.pick === "function") row.pick();
    },
    peekKey: row.tileKey && canPeekTileKey(row.tileKey) ? row.tileKey : undefined,
  };
}

/** ⌘P's built-in and + New items for `teamKey`'s tiles, how to open one in the focused group, and
 *  how to look at one in the quick view first. */
export function useQuickOpenBuiltIns(teamKey: string): {
  items: QuickPickerItem[];
  pick: (id: string) => boolean;
  peek: (id: string) => boolean;
} {
  const apps = useInstalledAppTiles(teamKey);
  const engine = useBrowserEngine();
  const things = builtInTileRows(teamKey, null, parseTeamKey(teamKey).orgSlug, apps)
    .filter((row) => !row.disabled)
    .map(thingEntry);
  const terminal = appEntry("Terminal", "A shell in the focused group", () => {
    const cell = actingTabTileOf(teamKey);
    if (cell) void openNewShellInTile(teamKey, { cell });
  });
  const note = appEntry(
    "Note",
    "An Untitled note that saves itself",
    () => void openNewNote(teamKey),
  );
  const browser = browserRows(engine, (key) => openKeyInTiles(teamKey, key))
    .filter((row) => !row.disabled && typeof row.pick === "function")
    .map((row) => appEntry("Browser tab", "Its new-tab page", row.pick as () => void));
  const entries = [note, terminal, ...browser, ...things];
  const entryOf = (id: string) => entries.find((e) => e.item.id === id);
  const pick = (id: string) => {
    const entry = entryOf(id);
    entry?.open();
    return !!entry;
  };
  return {
    items: entries.map((e) => e.item),
    pick,
    peek: (id) => {
      const entry = entryOf(id);
      if (!entry?.peekKey) return pick(id);
      peekTarget({ kind: "tile", key: entry.peekKey, label: entry.item.label });
      return true;
    },
  };
}
