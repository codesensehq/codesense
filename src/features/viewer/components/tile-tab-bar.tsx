// SPDX-License-Identifier: MIT
/**
 * The one tab bar every tile shows, with one tab or five: each tab's kind icon, its name and an
 * optional team chip, then + New tab, then the active tab's own controls, ⋯ and ✕. Built from
 * `TerminalTabBar`'s strip (the tablist keys, middle-click close, drag to reorder, the press that
 * never starts a tile drag) for any kind. The bar is a sibling of the tile's body, so a tab
 * added or closed redraws the bar only.
 *
 * A name truncates before its chip, which never shrinks. A cut-off name keeps its full text as
 * the tab's tooltip and accessible name. In a narrow tile (`useTabBarFit`, from the tile's size
 * provider) names drop their folders under 420 px, and the tabs past what fits fold into +N,
 * whose menu picks them; the active tab always shows. The tabs clip inside their own strip, so
 * no control ever covers one.
 *
 * Each tab has its own menu, `menuOf(key)`: a right-click on a tab (or the menu key, Shift+F10,
 * on a focused tab) opens that tab's menu where it was asked for, and never changes the active
 * tab. ⋯ opens the tile's menu (`tileMenu`), else the active tab's. A menu whose tab leaves the
 * bar closes with it.
 *
 * As a column tab bar (`column`) it draws in a cell of the window's top row over its column, not
 * above a tile's body: its tabs are 24 px pills, the active one a raised fill with no ring and its
 * ✕ always shown, and they fold into "+N ⌄" from what they measure against the cell's room
 * (`useColumnFold`), last first, before any would clip. The active tab never folds; it truncates
 * down to 72 px. The active tab's controls and ⋯ end the cell and never shrink, and the cell's
 * empty space drags the window, as the title bar's does.
 *
 * With `idsOf`, each tab names its body's panel (`aria-controls`) and carries the id its panel is
 * labelled by.
 *
 * With `newTabMenu`, + New tab opens that menu in a dialog anchored to it, its `aria-expanded`
 * saying whether it is open: a click, Enter or Space asks for it (`onNewTab`, else it opens at
 * once), and a second click closes it. Esc closes it and hands focus back to +; a pick leaves focus
 * where the pick sends it.
 *
 * With `onRename`, a tab `canRename` allows edits its name in place: a double-click on its name, or
 * a rename request for it (F2, its menu's Rename…; `requestTabRename`), opens the edit with the
 * text selected. Return keeps the new name and Esc the old one, focus back on the tab; clicking
 * away keeps it too.
 *
 * With `onRenameGroup`, the tile's group name edits the same way: a double-click on the bar's empty
 * part, or a rename request for `groupRequestId` (its ⋯ menu's Rename group…), opens the edit in
 * the bar's empty part with the name from `groupName`. An empty name asks for the default back.
 */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  AppWindow,
  Bot,
  BookOpen,
  ChevronDown,
  FileText,
  GitCompare,
  Inbox,
  LayoutDashboard,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Minus,
  PanelLeft,
  PanelRight,
  Plus,
  StickyNote,
  TerminalSquare,
  Users,
  X,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { InfoTip } from "@/components/ui/tooltip";
import { useTabRenameRequestStore } from "@/features/viewer/lib/terminal-tab-keys";
import {
  takeTileTabMenuRequest,
  useTileTabMenuRequest,
} from "@/features/viewer/lib/tile-tab-menu-request";
import { AgentTabIcon } from "./agent-tab-face";
import { FoldedTabsMark } from "./tile-tab-folded-mark";
import { useTileTabDetails, useTrackTabArrivals } from "@/features/viewer/lib/tile-tab-live";
import { useColumnFold, useHideInMenu } from "@/features/viewer/lib/use-column-fold";
import { InlineRename } from "@/shared/components/inline-rename";
import { StatusMark } from "@/shared/components/status-mark";
import { isCloseKey } from "@/shared/lib/shortcuts/close-key";
import { hasAnyModifier, hasCommandModifier, hasMod } from "@/shared/lib/shortcuts/keystroke";
import { MARK_WORDS } from "@/shared/lib/status-mark";
import { startDragging } from "@/shared/lib/titlebar";
import type { TileKind } from "@/shared/tiling/tile-kinds";
import { useTabBarFit } from "@/shared/tiling/use-tile-size-class";

import { waitingMark } from "./agent-tab-waiting";
import { MiddleTruncate } from "./middle-truncate";

export interface TileTab {
  key: string;
  kind: TileKind;
  /** The name the tab shows. */
  name: string;
  /** The tab's full text, its tooltip and accessible name. Default `name`. */
  fullName?: string;
  /** In place of the kind's icon (an agent's face, an HTML file's glyph). */
  icon?: ReactNode;
  /** An agent waiting on the person, and said so: a narrow bar keeps it ahead of the other
   *  tabs after the active one, and folds it into +N with a mark when there is no room. */
  waiting?: boolean;
  /** An agent whose tile shows a problem (crashed, its machine offline): folded into +N, its row
   *  keeps the mark and +N says how many. */
  problem?: "crashed" | "offline";
  /** The folder it is in, muted after the name; dropped with the names' folders in a narrow
   *  tile. */
  folder?: string;
  /** The tab's team chip, for a tab from another team. Never shrinks. */
  chip?: ReactNode;
  /** A mark after the name (an unread count, a stage pill). */
  badge?: ReactNode;
  /** Unsaved edits: the 6 px dot replaces ✕ as the tab's close control, "Unsaved, close". */
  dirty?: boolean;
  /** Unloaded while hidden, to save memory: it reloads when it shows. Its icon is dimmed and its
   *  tooltip and accessible name say so. */
  unloaded?: boolean;
  /** A preview tab, replaced by the next preview open: its name is in italics. */
  preview?: boolean;
  /** An agent added this tab and the person has not touched it yet: the tab pulses once and says
   *  so in its accessible name. `background` adds an accent dot, for a tab opened out of view. */
  addedBy?: { agent: string; background: boolean };
}

/** A column bar's unsaved dot: the editor strip's, which ✕ replaces on hover. */
const columnDot = (
  <>
    <span
      data-tile-tab-dot=""
      aria-hidden
      className="size-2 rounded-full bg-foreground/70 group-hover:hidden group-focus-within:hidden"
    />
    <X size={11} className="hidden group-hover:block group-focus-within:block" />
  </>
);

/** The unsaved dot, in ✕'s place. */
const unsavedDot = (
  <span data-tile-tab-dot="" aria-hidden className="h-1.5 w-1.5 rounded-full bg-foreground" />
);

export interface TileTabBarProps {
  tabs: readonly TileTab[];
  activeKey: string;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  /** – before □ and ×: parks the whole tile in the bottom bar. Unset, no button. */
  onMinimize?: () => void;
  /** □ / ⧉ before ×: expands the whole tile over its area, or restores it when `maximized`.
   *  Unset, no button; with `canMaximize` false it is disabled (nothing else to hide). */
  onMaximize?: () => void;
  maximized?: boolean;
  canMaximize?: boolean;
  /** ×: closes the whole tile, all its tabs. Unset, × closes the active tab. */
  onCloseGroup?: () => void;
  /** + New tab. Unset, with no `newTabMenu`, the button is not drawn. With `newTabMenu` it asks
   *  for that menu, which opens through `newTabOpen`. */
  onNewTab?: () => void;
  /** + New tab's menu, drawn in a dialog anchored to the button while `newTabOpen`. */
  newTabMenu?: ReactNode;
  newTabOpen?: boolean;
  onNewTabOpenChange?: (open: boolean) => void;
  /** Before the tabs: a control the bar's place owns (an area's workspace ▾ on the tile that
   *  carries it; the file area's + Workspace while no workspace is open). Unset, nothing. */
  leading?: ReactNode;
  /** After the tabs, before the controls: the active tab's identity (a folder, a source). */
  identity?: ReactNode;
  /** The active tab's own controls, at the right before ⋯. */
  controls?: ReactNode;
  /** A tab's menu items, for ⋯ (the active tab) and a right-click on any tab. Unset or
   *  empty for a key, that tab has no menu. */
  menuOf?: (key: string) => ReactNode;
  /** The tile's own menu items, for ⋯ in place of the active tab's. */
  tileMenu?: ReactNode;
  /** A tab's own id and its body's panel id. Unset, tabs name no panel. */
  idsOf?: (key: string) => { tab: string; panel: string };
  /** The tiles' drag: a press on a tab (its key) or on the bar's empty part (null, the tile).
   *  A tab moved along its bar is the same drag: it reorders. */
  onDragPress?: (e: ReactPointerEvent<HTMLElement>, key: string | null) => void;
  /** Where a tab dragged along this bar would drop: the gap before the drawn tab at this
   *  place, or after the last. The tabs from the gap on slide aside to open it. */
  dropGap?: number | null;
  /** The tab dragged from this bar, wherever it goes: its pill stays as a dashed placeholder until
   *  the drop, and is drawn lifted while it has a gap along this bar. */
  dragKey?: string | null;
  /** Renames a tab's label. Unset, no tab renames, and the bar takes no rename request. */
  onRename?: (key: string, name: string) => void;
  /** Whether the tab `key` renames. Default every tab, with `onRename`. */
  canRename?: (key: string) => boolean;
  /** A double-click on the pill of a tab that doesn't rename: reveals what it shows (a file in
   *  the nav). Unset, it does nothing. */
  onRevealTab?: (key: string) => void;
  /** A column tab bar, in the window's top row over its column; `label` names its tab list.
   *  Tab from its last control calls `onTabOut`, which moves focus into the column (the bar's
   *  body, in its tile below) and says whether it did. */
  column?: {
    label: string;
    onTabOut?: () => boolean;
    /** A hide button after ⋯, which takes it into ⋯ as its last row when the cell is too narrow
     *  for both, +N and the active pill. `keys` is its shortcut, as the tooltip shows it. */
    hide?: { label: string; keys: string; onHide: () => void; side?: "left" | "right" };
    /** An expand button after ⋯ and before hide: a box icon that fills the row, or restores when
     *  `expanded`. `label` is its steady name, with `aria-pressed` for the state; `keys` is its
     *  shortcut, as the tooltip shows it. */
    expand?: { label: string; keys: string; expanded: boolean; onToggle: () => void };
    /** The column's own rows (`DropdownMenuItem`s) at the end of ⋯, after the active tab's. */
    menu?: ReactNode;
  };
  /** The group's name now, read when its edit opens. Set with `onRenameGroup`. */
  groupName?: () => string;
  /** Renames the group; returns why it can't, else null. Unset, the group has no rename. */
  onRenameGroup?: (name: string) => string | null;
  /** The id a rename request for the group names (`groupRequestIdOf`, in `tile-group-names.ts`). */
  groupRequestId?: string;
}

/** The gap between a column bar's pills, and before its "+N". */
const COLUMN_GAP_PX = 4;
/** The gap between a tile bar's tabs (`gap-0.5`). */
const TILE_GAP_PX = 2;

/** How far the tabs past a drop gap slide to open it. */
const GAP_PX = 24;

/** Each kind's icon, on its tab and on its pin. */
export const KIND_ICONS: Record<TileKind, typeof FileText> = {
  dashboard: LayoutDashboard,
  file: FileText,
  path: FileText,
  story: BookOpen,
  diff: GitCompare,
  notes: StickyNote,
  inbox: Inbox,
  agent: Bot,
  shell: TerminalSquare,
  party: Users,
  page: AppWindow,
};

const ICON_SIZE = 12;

/** A tab's icon when it brings none: an agent's face with its marks, else its kind's glyph. The
 *  agent face is drawn here, not in its tab face, so the faces stay pure. */
function TabKindIcon({ tab, Icon }: { tab: TileTab; Icon: typeof FileText }) {
  return tab.kind === "agent" ? (
    <AgentTabIcon tileKey={tab.key} />
  ) : (
    <Icon size={ICON_SIZE} className="opacity-70" />
  );
}

const PLUS =
  "flex h-6 w-6 flex-shrink-0 items-center justify-center self-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground";

/** A name without its folders. */
const leafName = (name: string) => name.slice(name.lastIndexOf("/") + 1);

export function TileTabBar({
  tabs: allTabs,
  activeKey,
  onSelect,
  onClose,
  onMinimize,
  onMaximize,
  maximized = false,
  canMaximize = true,
  onCloseGroup,
  onNewTab,
  newTabMenu,
  newTabOpen = false,
  onNewTabOpenChange,
  leading,
  identity,
  controls,
  menuOf,
  tileMenu,
  idsOf,
  onDragPress,
  dropGap = null,
  dragKey = null,
  onRename,
  canRename = () => true,
  onRevealTab,
  column,
  groupName,
  onRenameGroup,
  groupRequestId,
}: TileTabBarProps) {
  const fit = useTabBarFit();
  const plusRef = useRef<HTMLButtonElement>(null);
  // Esc hands focus back to +; a pick or a click away leaves it where it went.
  const newTabEscRef = useRef(false);
  // Both bars measure what fits in their lane, the room their controls leave.
  const laneRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const foldRef = useRef<HTMLButtonElement>(null);
  const plusWrapRef = useRef<HTMLDivElement>(null);
  const [foldRefs] = useState(() => ({
    lane: laneRef,
    list: listRef,
    fold: foldRef,
    after: plusWrapRef,
  }));
  // A column bar's hide button moves into ⋯ when the cell cannot hold both.
  const barRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const hideRef = useRef<HTMLButtonElement>(null);
  const [hideRefs] = useState(() => ({
    bar: barRef,
    fold: foldRef,
    more: moreRef,
    hide: hideRef,
  }));
  const hideInMenu = useHideInMenu(!!column?.hide, hideRefs, COLUMN_GAP_PX);
  const foldedKeys = useColumnFold(
    allTabs.map((t) => t.key),
    activeKey,
    foldRefs,
    column ? COLUMN_GAP_PX : TILE_GAP_PX,
  );
  const tabs = allTabs.filter((t) => !foldedKeys.includes(t.key));
  const folded = allTabs.filter((t) => foldedKeys.includes(t.key));
  // Waiting tabs past what fits fold into +N, which says so.
  const foldedWaiting = folded.filter((t) => t.waiting).length;
  // So do crashed and offline agents', marked with the worse of them.
  const foldedProblems = folded.filter((t) => t.problem);
  const foldedProblem = foldedProblems.some((t) => t.problem === "crashed")
    ? "crashed"
    : foldedProblems[0]?.problem;
  // A tab whose words change on its own (an agent's) adds them through its live detail.
  const details = useTileTabDetails(tabs.map((t) => t.key));
  useTrackTabArrivals(
    allTabs.map((t) => t.key),
    activeKey,
  );
  const pillRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // A gap beside the dragged tab's own place moves nothing, so nothing slides.
  const dragFrom =
    dropGap === null || dragKey === null ? -1 : tabs.findIndex((t) => t.key === dragKey);
  const opens =
    dropGap !== null && (dragFrom < 0 || (dropGap !== dragFrom && dropGap !== dragFrom + 1));
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const activeIdx = tabs.findIndex((t) => t.key === activeKey);
  const stopKey = tabs.some((t) => t.key === focusedKey)
    ? focusedKey
    : (tabs[activeIdx]?.key ?? tabs[0]?.key);
  const active = tabs[activeIdx];
  const activeName = active ? (active.fullName ?? active.name) : "";
  const ownMenu = tileMenu ?? (active && menuOf?.(active.key));
  // Too narrow for the hide button, its row ends ⋯.
  const hide = column?.hide;
  const columnMenu = column?.menu;
  const withColumn =
    ownMenu && columnMenu ? (
      <>
        {ownMenu}
        <DropdownMenuSeparator />
        {columnMenu}
      </>
    ) : (
      (ownMenu ?? columnMenu)
    );
  // Under the folders threshold the bar keeps its controls, ⋯ and ✕; expand, maximize and minimize
  // fold into ⋯.
  const narrow = !fit.folders;
  const foldExpand = narrow ? column?.expand : undefined;
  const foldMinimize = narrow ? onMinimize : undefined;
  const foldMaximize = narrow ? onMaximize : undefined;
  const maximizeLabel = maximized ? "Restore tile group" : "Maximize tile group";
  const foldsControls = !!(foldExpand || foldMinimize || foldMaximize);
  const menu =
    (hide && hideInMenu) || foldsControls ? (
      <>
        {withColumn}
        {withColumn && <DropdownMenuSeparator />}
        {hide && hideInMenu && (
          <DropdownMenuItem onSelect={hide.onHide}>
            {hide.label}
            <DropdownMenuShortcut>{hide.keys}</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {foldExpand && (
          <DropdownMenuItem onSelect={foldExpand.onToggle}>
            {foldExpand.label}
            <DropdownMenuShortcut>{foldExpand.keys}</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {foldMaximize && (
          <DropdownMenuItem disabled={!canMaximize} onSelect={foldMaximize}>
            {canMaximize ? maximizeLabel : "Nothing else to hide"}
          </DropdownMenuItem>
        )}
        {foldMinimize && (
          <DropdownMenuItem onSelect={foldMinimize}>Minimize group</DropdownMenuItem>
        )}
      </>
    ) : (
      withColumn
    );
  // The tab whose menu a right-click opened, and where.
  const [tabMenu, setTabMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  // A menu whose tab has left the bar is forgotten, so it does not come back with the tab.
  if (tabMenu && !allTabs.some((t) => t.key === tabMenu.key)) setTabMenu(null);
  const tabMenuItems =
    tabMenu && allTabs.some((t) => t.key === tabMenu.key) && menuOf?.(tabMenu.key);
  const openTabMenu = (key: string, x: number, y: number) => {
    if (menuOf?.(key)) setTabMenu({ key, x, y });
  };

  // The tab whose name is being edited; the edit hands focus back to its tab after Return or Esc.
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const editingRef = useRef<string | null>(null);
  editingRef.current = editingKey;
  const [refocusKey, setRefocusKey] = useState<string | null>(null);
  const renames = (key: string) => !!onRename && canRename(key);
  const startRename = (key: string) => {
    if (groupRenames && key === groupRequestId) setEditingGroup(true);
    else if (renames(key)) setEditingKey(key);
  };
  const endRename = (key: string, refocus: boolean) => {
    setEditingKey((current) => (current === key ? null : current));
    if (refocus) setRefocusKey(key);
  };
  useEffect(() => {
    if (refocusKey === null) return;
    setRefocusKey(null);
    pillRefs.current[tabs.findIndex((t) => t.key === refocusKey)]?.focus();
  }, [refocusKey, tabs]);
  // A rename request (F2, a menu's Rename…) for a tab of this bar opens its edit, once.
  const tabKeys = allTabs.map((t) => t.key).join("\n");
  const takesRenames = !!onRename;
  const [editingGroup, setEditingGroup] = useState(false);
  const groupRenames = !!onRenameGroup && !!groupRequestId;
  useEffect(() => {
    if (!takesRenames && !groupRenames) return;
    const keys = new Set(takesRenames ? tabKeys.split("\n") : []);
    if (groupRenames && groupRequestId) keys.add(groupRequestId);
    const take = ({ request }: ReturnType<typeof useTabRenameRequestStore.getState>) => {
      if (!request || !keys.has(request.tabId)) return;
      useTabRenameRequestStore.setState({ request: null });
      // From a menu row: the edit opens once the menu has closed, or the menu's focus trap
      // would take focus straight back out of it.
      if (menuOpenRef.current) pendingRenameRef.current = request.tabId;
      else startRename(request.tabId);
    };
    take(useTabRenameRequestStore.getState());
    return useTabRenameRequestStore.subscribe(take);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the keys and the flag are the trigger; `startRename` reads this render's props
  }, [tabKeys, takesRenames, groupRenames, groupRequestId]);
  // A tab menu request (the palette's Move Tab to…) for a tab of this bar opens that tab's menu
  // under it, once.
  const takesMenus = !!menuOf;
  useEffect(() => {
    if (!takesMenus) return;
    const keys = new Set(tabKeys.split("\n"));
    const take = () => {
      const key = takeTileTabMenuRequest(keys);
      if (key === null) return;
      const pill = pillRefs.current[tabs.findIndex((t) => t.key === key)];
      const rect = pill?.getBoundingClientRect();
      openTabMenu(key, rect?.left ?? 0, rect?.bottom ?? 0);
    };
    take();
    return useTileTabMenuRequest.subscribe(take);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the keys and the flag are the trigger; `openTabMenu` reads this render's props
  }, [tabKeys, takesMenus]);
  // A menu closing hands focus back to what opened it, unless one of its rows asked for a rename:
  // that edit opens now and takes focus.
  const menuOpenRef = useRef(false);
  const [moreOpen, setMoreOpen] = useState(false);
  menuOpenRef.current = !!tabMenuItems || moreOpen;
  const pendingRenameRef = useRef<string | null>(null);
  const keepRenameFocus = (e: Event) => {
    const pending = pendingRenameRef.current;
    pendingRenameRef.current = null;
    if (pending !== null && (renames(pending) || (groupRenames && pending === groupRequestId))) {
      e.preventDefault();
      startRename(pending);
    } else if (editingRef.current !== null) e.preventDefault();
  };

  const onPillKeyDown = (e: KeyboardEvent<HTMLButtonElement>, tab: TileTab, idx: number) => {
    // The menu key and Shift+F10 open the focused tab's menu under it.
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey && !hasCommandModifier(e))) {
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      openTabMenu(tab.key, rect.left, rect.bottom);
      return;
    }
    // Any chord belongs to the global shortcuts.
    if (hasAnyModifier(e)) return;
    if (isCloseKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      pillRefs.current[idx + 1 < tabs.length ? idx + 1 : idx - 1]?.focus();
      onClose(tab.key);
      return;
    }
    const last = tabs.length - 1;
    const targets: Record<string, number> = {
      ArrowRight: idx === last ? 0 : idx + 1,
      ArrowLeft: idx === 0 ? last : idx - 1,
      Home: 0,
      End: last,
    };
    const to = targets[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    pillRefs.current[to]?.focus();
  };

  const newTab = newTabMenu ? (
    <Popover open={newTabOpen} onOpenChange={onNewTabOpenChange}>
      <InfoTip label="New tab" side="top">
        <PopoverAnchor asChild>
          <button
            ref={plusRef}
            type="button"
            aria-label="New tab"
            aria-haspopup="dialog"
            aria-expanded={newTabOpen}
            onClick={() => {
              if (newTabOpen) onNewTabOpenChange?.(false);
              else if (onNewTab) onNewTab();
              else onNewTabOpenChange?.(true);
            }}
            className={PLUS}
          >
            <Plus size={ICON_SIZE} />
          </button>
        </PopoverAnchor>
      </InfoTip>
      <PopoverContent
        align="start"
        aria-label="New tab in this tile"
        className="w-60 gap-0 p-1"
        // A press on + itself toggles the menu shut through its click.
        onInteractOutside={(e) => {
          if (plusRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
        onEscapeKeyDown={() => {
          newTabEscRef.current = true;
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (newTabEscRef.current) plusRef.current?.focus();
          newTabEscRef.current = false;
        }}
      >
        {newTabMenu}
      </PopoverContent>
    </Popover>
  ) : (
    onNewTab && (
      <InfoTip label="New tab" side="top">
        <button
          type="button"
          aria-label="New tab"
          aria-haspopup="dialog"
          onClick={onNewTab}
          className={PLUS}
        >
          <Plus size={ICON_SIZE} />
        </button>
      </InfoTip>
    )
  );

  return (
    <div
      ref={barRef}
      data-testid="tile-tab-bar"
      data-tile-bar=""
      data-column-bar={column ? "" : undefined}
      className={
        column
          ? "flex h-10 min-w-0 flex-1 items-end gap-1 px-1.5 select-none"
          : "flex h-8 min-w-0 flex-shrink-0 items-center gap-0.5 border-b border-border bg-muted/40 pl-1 pr-1 select-none"
      }
      // A column bar's empty space is the title bar's: it drags the window, and a double-click
      // zooms it.
      onMouseDown={column ? startDragging : undefined}
      // The column is far from its bar in the page: Tab from the bar's last control goes on into
      // it, as it would from a tile's own bar to its body.
      onKeyDown={
        column?.onTabOut &&
        ((e) => {
          // ⌥Tab is WebKit's Tab through buttons.
          if (e.key !== "Tab" || e.shiftKey || hasMod(e)) return;
          const stops = [
            ...e.currentTarget.querySelectorAll<HTMLElement>("button, [tabindex]"),
          ].filter(
            (el) => el.tabIndex >= 0 && !el.hidden && el.getAttribute("aria-hidden") !== "true",
          );
          if (e.target !== stops.at(-1)) return;
          if (column.onTabOut?.()) e.preventDefault();
        })
      }
      // A press anywhere on the bar belongs to the bar (its buttons, the tiles' drag of this
      // tile from its empty part), never the drag of a tile around it.
      onPointerDown={(e) => {
        e.stopPropagation();
        // A press in a menu drawn from the bar (out of it, in a portal) is the menu's.
        if (!e.currentTarget.contains(e.target as Node)) return;
        const onControl = (e.target as Element).closest("button, a, input, [role='menuitem']");
        if (onDragPress && e.button === 0 && !onControl) onDragPress(e, null);
      }}
      // A double-click on the bar's empty part renames the group; on a tab's name, the tab.
      onDoubleClick={(e) => {
        if (!groupRenames) return;
        if ((e.target as Element).closest("button, a, input, [role='tab'], [role='menuitem']"))
          return;
        setEditingGroup(true);
      }}
    >
      {leading}
      {/* A column bar's pills and +N take what its controls leave; a tile's bar lays them out
          as before. */}
      <div
        ref={laneRef}
        className={
          column
            ? // Never narrower than the active pill's floor and +N: the controls before ⋯ give
              // way first.
              `flex flex-1 items-end gap-1 ${folded.length > 0 ? "min-w-[120px]" : "min-w-[72px]"}`
            : // A tile's lane takes what its controls leave, so its tabs are measured against it;
              // its + sits in the lane, after +N.
              "flex min-w-0 flex-1 items-center gap-0.5"
        }
      >
        <div
          ref={listRef}
          role="tablist"
          aria-label={column?.label ?? "Tabs in this tile"}
          className={`flex ${column ? "items-end min-w-[72px] gap-0 overflow-x-clip" : "items-center min-w-0 gap-0.5 overflow-hidden"}`}
        >
          {tabs.map((tab, idx) => {
            const isActive = tab.key === activeKey;
            // As main's viewer tabs: no divider beside the active tab.
            const hideRightDivider = isActive || idx === activeIdx - 1;
            const own = tab.fullName ?? tab.name;
            const described = details[idx] ? `${own} · ${details[idx]}` : own;
            const detailed = tab.unloaded ? `${described} · unloaded to save memory` : described;
            const full = tab.addedBy ? `${detailed}, added by ${tab.addedBy.agent}` : detailed;
            const Icon = KIND_ICONS[tab.kind];
            const ids = idsOf?.(tab.key);
            const lifted = idx === dragFrom;
            const placeholder = tab.key === dragKey;
            const slides = opens && !lifted && idx >= (dropGap ?? Infinity);
            return (
              <div
                key={tab.key}
                role="presentation"
                data-tile-tab={tab.key}
                data-tile-tab-lifted={lifted ? "" : undefined}
                data-tile-tab-placeholder={placeholder ? "" : undefined}
                data-tile-tab-slid={slides ? "" : undefined}
                style={{
                  ...(slides ? { transform: `translateX(${GAP_PX}px)` } : null),
                  ...(column && !hideRightDivider
                    ? { borderColor: "var(--cs-tab-border, var(--border))" }
                    : null),
                }}
                className={`group relative flex transition-transform duration-150 ${
                  // In a column bar the active tab gives way last, truncating to its 72 px floor;
                  // the others fold instead of shrinking. A tile's tabs clip at 56 px, which keeps
                  // the ✕ (right-1, 20 px) off the pill's centre, where a click lands.
                  column
                    ? `items-end ${isActive ? "min-w-[72px] shrink" : "shrink-0"}${hideRightDivider ? "" : " border-r"}`
                    : "items-center min-w-14"
                } ${lifted ? "opacity-40" : ""} ${
                  placeholder
                    ? "rounded-[6px] outline-1 -outline-offset-1 outline-dashed outline-border"
                    : ""
                } ${dropGap === idx ? "border-l-2 border-accent" : ""} ${
                  dropGap === tabs.length && idx === tabs.length - 1
                    ? "border-r-2 border-accent"
                    : ""
                }`}
              >
                {editingKey === tab.key && (
                  <RenameField
                    name={tab.name}
                    onRename={(name) => onRename?.(tab.key, name)}
                    onEnd={(refocus) => endRename(tab.key, refocus)}
                  />
                )}
                <button
                  ref={(el) => {
                    pillRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  hidden={editingKey === tab.key}
                  id={ids?.tab}
                  aria-controls={ids?.panel}
                  aria-selected={isActive}
                  aria-label={tab.waiting ? `${full}, waiting for you` : full}
                  aria-haspopup={menuOf?.(tab.key) ? "menu" : undefined}
                  title={full}
                  tabIndex={tab.key === stopKey ? 0 : -1}
                  data-active={isActive ? "true" : "false"}
                  data-tile-tab-added={tab.addedBy ? "" : undefined}
                  style={
                    column && isActive
                      ? { borderColor: "var(--cs-tab-border, var(--border))" }
                      : undefined
                  }
                  className={`flex min-w-0 items-center gap-1.5 text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 ${
                    column
                      ? // Main's viewer tabs: the active one joins the file below it.
                        `pl-3 pr-7 ${
                          isActive
                            ? "cs-tab-item-active relative z-10 -mb-px h-8 rounded-t-md border-x border-t font-medium"
                            : "cs-tab-item mx-0.5 mb-0.5 h-7"
                        }`
                      : `h-6 rounded-[6px] pl-2.5 pr-7 ${
                          isActive
                            ? "font-medium text-foreground"
                            : "text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground"
                        }`
                  }`}
                  onClick={() => onSelect(tab.key)}
                  onDoubleClick={() => {
                    if (!renames(tab.key)) onRevealTab?.(tab.key);
                  }}
                  onFocus={() => setFocusedKey(tab.key)}
                  onBlur={() => setFocusedKey(null)}
                  onKeyDown={(e) => onPillKeyDown(e, tab, idx)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openTabMenu(tab.key, e.clientX, e.clientY);
                  }}
                  onPointerDown={(e) => {
                    if (e.button === 0) onDragPress?.(e, tab.key);
                    if (e.button === 1) {
                      e.preventDefault();
                      onClose(tab.key);
                    }
                  }}
                >
                  <span
                    className={`flex flex-shrink-0 items-center ${tab.unloaded ? "opacity-50" : ""}`}
                    data-tile-tab-unloaded={tab.unloaded ? "" : undefined}
                    aria-hidden
                  >
                    {tab.icon ?? <TabKindIcon tab={tab} Icon={Icon} />}
                  </span>
                  <MiddleTruncate
                    data-tile-tab-name=""
                    data-fit-text={fit.folders ? tab.name : leafName(tab.name)}
                    text={fit.folders ? tab.name : leafName(tab.name)}
                    // In a narrow tile an agent tab not shown is its face and mark; its name stays
                    // in its tooltip and accessible name.
                    // A tab waiting on the person names itself in the needs ink.
                    className={
                      !fit.agentNames && tab.kind === "agent" && !isActive
                        ? "sr-only"
                        : `min-w-0${tab.preview ? " italic" : ""}${tab.waiting ? " text-needs-ink" : ""}`
                    }
                    onDoubleClick={
                      renames(tab.key)
                        ? (e) => {
                            e.stopPropagation();
                            startRename(tab.key);
                          }
                        : undefined
                    }
                  />
                  {tab.folder && fit.folders && (
                    <MiddleTruncate
                      data-tile-tab-folder=""
                      text={tab.folder}
                      className="min-w-0 shrink-[4] font-normal text-muted-foreground"
                    />
                  )}
                  {tab.badge && (
                    <span className="flex flex-shrink-0 items-center">{tab.badge}</span>
                  )}
                  {tab.addedBy?.background && (
                    <span
                      data-tile-tab-added-dot=""
                      aria-hidden
                      className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-accent"
                    />
                  )}
                  {tab.chip && (
                    <span data-tile-tab-chip="" className="flex flex-shrink-0 items-center">
                      {tab.chip}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  aria-hidden
                  tabIndex={-1}
                  data-tile-tab-close=""
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onClose(tab.key)}
                  className={`absolute right-1 z-20 flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-opacity hover:text-foreground ${
                    column ? (isActive ? "bottom-[5px]" : "bottom-1.5") : "top-0.5"
                  } ${
                    tab.dirty || (column && isActive)
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                  }`}
                >
                  {tab.dirty ? column ? columnDot : unsavedDot : <X size={11} />}
                </button>
              </div>
            );
          })}
        </div>
        {folded.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                ref={foldRef}
                type="button"
                aria-label={[
                  `${folded.length} more tabs`,
                  foldedWaiting > 0 && `${foldedWaiting} waiting for you`,
                  foldedProblems.length > 0 && `${foldedProblems.length} crashed or offline`,
                ]
                  .filter(Boolean)
                  .join(", ")}
                data-tile-tab-more=""
                className={`relative flex h-6 flex-shrink-0 items-center gap-1 rounded px-1.5 ${column ? "mb-1 self-end" : "self-center"} text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground${
                  // A column bar's +N is a pill with a chevron, outlined at rest.
                  column
                    ? " gap-0.5 pr-1 ring-1 ring-border ring-inset data-[state=open]:bg-foreground/[0.07] data-[state=open]:text-foreground"
                    : ""
                }`}
              >
                +{folded.length}
                {column && <ChevronDown size={ICON_SIZE} aria-hidden />}
                {foldedWaiting > 0 && (
                  <span
                    data-tile-tab-more-waiting=""
                    aria-hidden
                    className="h-1.5 w-1.5 rounded-full bg-[var(--cs-status-needs)]"
                  />
                )}
                {foldedProblem && (
                  <StatusMark mark={foldedProblem} size="sm" data-tile-tab-more-problem="" />
                )}
                <FoldedTabsMark keys={folded.map((t) => t.key)} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {folded.map((tab) => (
                <DropdownMenuItem
                  key={tab.key}
                  title={tab.fullName ?? tab.name}
                  aria-label={
                    tab.waiting || tab.problem
                      ? [
                          fit.folders ? tab.name : leafName(tab.name),
                          tab.problem && MARK_WORDS[tab.problem].toLowerCase(),
                          tab.waiting && "waiting for you",
                        ]
                          .filter(Boolean)
                          .join(", ")
                      : undefined
                  }
                  onSelect={() => onSelect(tab.key)}
                >
                  {/* A waiting tab's row says so in the needs tone, its name and its "?", an agent's
                    or a terminal's alike. */}
                  <span
                    data-tile-tab-more-needs-name={tab.waiting ? "" : undefined}
                    className={tab.waiting ? "text-needs-ink" : undefined}
                  >
                    {fit.folders ? tab.name : leafName(tab.name)}
                  </span>
                  {tab.waiting
                    ? waitingMark
                    : tab.problem && (
                        <StatusMark
                          mark={tab.problem}
                          size="sm"
                          data-tile-tab-problem={tab.problem}
                        />
                      )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!column && newTab && (
          <div ref={plusWrapRef} className="flex flex-shrink-0 items-center">
            {newTab}
          </div>
        )}
      </div>
      {tabMenuItems && (
        <DropdownMenu open onOpenChange={(open) => !open && setTabMenu(null)}>
          <DropdownMenuTrigger asChild>
            <span
              aria-hidden
              className="pointer-events-none fixed h-0 w-0"
              style={{ left: tabMenu.x, top: tabMenu.y }}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            data-tile-tab-menu={tabMenu.key}
            onCloseAutoFocus={keepRenameFocus}
          >
            {tabMenuItems}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {column && newTab}
      {editingGroup && onRenameGroup && (
        <GroupNameField
          name={groupName?.() ?? ""}
          onRename={onRenameGroup}
          onEnd={() => setEditingGroup(false)}
        />
      )}
      {identity && (
        <span
          data-tile-identity=""
          className="flex min-w-0 items-center text-xs text-muted-foreground"
        >
          {identity}
        </span>
      )}
      <div
        data-tile-controls=""
        className={`ml-auto flex gap-0.5 ${column ? "mb-1 min-w-0 items-center self-end" : "flex-shrink-0 items-center self-center"}`}
      >
        {column && controls ? (
          // In a column bar the active tab's controls clip before ⋯, which never does.
          <span className="flex min-w-0 items-center gap-0.5 overflow-hidden">{controls}</span>
        ) : (
          controls
        )}
        {menu && (
          <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
            <DropdownMenuTrigger asChild>
              <button
                ref={moreRef}
                type="button"
                aria-label={`More for ${activeName}`}
                className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              >
                <MoreHorizontal size={ICON_SIZE} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={keepRenameFocus}>
              {menu}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {column?.expand && !foldExpand && (
          <InfoTip
            label={`${column.expand.expanded ? "Restore" : "Expand"} ${column.expand.keys}`}
            side="bottom"
          >
            <button
              type="button"
              aria-label={column.expand.label}
              aria-pressed={column.expand.expanded}
              data-testid="file-area-expand"
              onClick={column.expand.onToggle}
              className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            >
              {column.expand.expanded ? (
                <Minimize2 size={ICON_SIZE} />
              ) : (
                <Maximize2 size={ICON_SIZE} />
              )}
            </button>
          </InfoTip>
        )}
        {hide && !hideInMenu && (
          <InfoTip label={`${hide.label} ${hide.keys}`} side="bottom">
            <button
              ref={hideRef}
              type="button"
              aria-label={hide.label}
              onClick={hide.onHide}
              className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            >
              {hide.side === "left" ? (
                <PanelLeft size={ICON_SIZE} />
              ) : (
                <PanelRight size={ICON_SIZE} />
              )}
            </button>
          </InfoTip>
        )}
        {onMinimize && !foldMinimize && (
          <button
            type="button"
            aria-label="Minimize tile group"
            title="Minimize tile group"
            onClick={onMinimize}
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          >
            <Minus size={ICON_SIZE} />
          </button>
        )}
        {onMaximize && !foldMaximize && (
          <button
            type="button"
            aria-label={maximizeLabel}
            title={canMaximize ? maximizeLabel : "Nothing else to hide"}
            aria-pressed={maximized}
            disabled={!canMaximize}
            onClick={onMaximize}
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            {maximized ? <Minimize2 size={ICON_SIZE} /> : <Maximize2 size={ICON_SIZE} />}
          </button>
        )}
        {/* A column bar's active pill carries its own ✕. */}
        {onCloseGroup && !column ? (
          <button
            type="button"
            aria-label="Close tile group"
            title="Close tile group"
            onClick={onCloseGroup}
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          >
            <X size={ICON_SIZE} />
          </button>
        ) : (
          active &&
          !column && (
            <button
              type="button"
              aria-label={active.dirty ? "Unsaved, close" : `Close ${activeName}`}
              onClick={() => onClose(active.key)}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            >
              {active.dirty ? unsavedDot : <X size={ICON_SIZE} />}
            </button>
          )
        )}
      </div>
    </div>
  );
}

/** A tab's name being edited, in the tab's place: Return keeps it and Esc the old one, each handing
 *  focus back to the tab (`onEnd(true)`); clicking away keeps it and leaves focus where it went. */
function RenameField({
  name,
  onRename,
  onEnd,
}: {
  name: string;
  onRename(name: string): void;
  onEnd(refocus: boolean): void;
}) {
  const byKey = useRef(false);
  return (
    <span
      className="flex h-6 min-w-0 items-center pl-2.5 pr-2 text-xs"
      onKeyDownCapture={(e) => {
        if (e.key === "Enter" || e.key === "Escape") byKey.current = true;
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <InlineRename
        value={name}
        ariaLabel="Tab name"
        className="w-full min-w-[40px] bg-transparent text-xs text-inherit outline-none"
        onSubmit={(next) => {
          onRename(next);
          onEnd(byKey.current);
        }}
        onCancel={() => onEnd(byKey.current)}
      />
    </span>
  );
}

/** A group's name being edited, in the bar's empty part: Return keeps it, Esc and a click away
 *  leave it as it was; an empty name asks for the default back. */
function GroupNameField({
  name,
  onRename,
  onEnd,
}: {
  name: string;
  onRename(name: string): string | null;
  onEnd(): void;
}) {
  return (
    <span
      data-tile-group-name=""
      className="flex h-6 min-w-[120px] max-w-64 flex-1 items-center px-2 text-xs"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <InlineRename
        value={name}
        ariaLabel="Group name"
        allowEmpty
        className="w-full min-w-[40px] rounded bg-background/60 px-1 text-xs text-inherit outline-none ring-1 ring-border"
        onSubmit={async (next) => {
          const problem = onRename(next);
          if (!problem) onEnd();
          return problem;
        }}
        onCancel={onEnd}
      />
    </span>
  );
}

/** A folded tile's name: the rail's tooltip and, after "Unfold", its accessible name. */
export const railNameOf = (tab: TileTab) => tab.fullName ?? tab.name;

/** A folded tile's rail face: its front tab's icon, and the tile's tab count from two tabs. No
 *  text is drawn sideways: the name is the rail's tooltip (`railNameOf`). */
export function TileRailFace({ tab, count = 1 }: { tab: TileTab; count?: number }) {
  const Icon = KIND_ICONS[tab.kind];
  return (
    <span
      className="relative flex h-[22px] w-[22px] flex-shrink-0 items-center justify-center"
      aria-hidden
    >
      {tab.icon ?? <TabKindIcon tab={tab} Icon={Icon} />}
      {count > 1 && (
        <Badge
          data-tile-rail-count=""
          className="absolute -top-1 -right-1.5 h-4 min-w-4 px-1 text-[10px] ring-2 ring-background"
        >
          {count}
        </Badge>
      )}
    </span>
  );
}
