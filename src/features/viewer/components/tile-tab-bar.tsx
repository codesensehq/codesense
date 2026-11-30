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
 * tab. ⋯ opens the active tab's. A menu whose tab leaves the bar closes with it.
 *
 * With `idsOf`, each tab names its body's panel (`aria-controls`) and carries the id its panel is
 * labelled by.
 */
import {
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Bot,
  BookOpen,
  FileText,
  GitCompare,
  Inbox,
  LayoutDashboard,
  MoreHorizontal,
  Plus,
  StickyNote,
  TerminalSquare,
  X,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InfoTip } from "@/components/ui/tooltip";
import { isCloseKey } from "@/shared/lib/shortcuts/close-key";
import { hasAnyModifier, hasCommandModifier } from "@/shared/lib/shortcuts/keystroke";
import type { TileKind } from "@/shared/tiling/tile-kinds";
import { useTabBarFit } from "@/shared/tiling/use-tile-size-class";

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
  /** The tab's team chip, for a tab from another team. Never shrinks. */
  chip?: ReactNode;
  /** A mark after the name (an unread count, a stage pill). */
  badge?: ReactNode;
}

export interface TileTabBarProps {
  tabs: readonly TileTab[];
  activeKey: string;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  onReorder?: (from: number, to: number) => void;
  /** + New tab. Unset, the button is not drawn. */
  onNewTab?: () => void;
  /** After the tabs, before the controls: the active tab's identity (a folder, a source). */
  identity?: ReactNode;
  /** The active tab's own controls, at the right before ⋯. */
  controls?: ReactNode;
  /** A tab's menu items, for ⋯ (the active tab) and a right-click on any tab. Unset or
   *  empty for a key, that tab has no menu. */
  menuOf?: (key: string) => ReactNode;
  /** A tab's own id and its body's panel id. Unset, tabs name no panel. */
  idsOf?: (key: string) => { tab: string; panel: string };
  /** The tiles' drag: a press on a tab (its key) or on the bar's empty part (null, the tile).
   *  Set, it replaces the bar's own reorder: a tab moved along its bar is the same drag. */
  onDragPress?: (e: ReactPointerEvent<HTMLElement>, key: string | null) => void;
  /** Where a tab dragged along this bar would drop: the gap before the drawn tab at this
   *  place, or after the last. */
  dropGap?: number | null;
}

const KIND_ICONS: Record<TileKind, typeof FileText> = {
  dashboard: LayoutDashboard,
  file: FileText,
  story: BookOpen,
  diff: GitCompare,
  notes: StickyNote,
  inbox: Inbox,
  agent: Bot,
  shell: TerminalSquare,
};

const ICON_SIZE = 12;

/** A name without its folders. */
const leafName = (name: string) => name.slice(name.lastIndexOf("/") + 1);

/** The tabs drawn in a bar that fits `fits`: the first ones, with the active one always among
 *  them, in bar order; and the rest, for +N. */
function splitFit(tabs: readonly TileTab[], activeKey: string, fits: number) {
  if (tabs.length <= fits) return { shown: tabs, folded: [] as TileTab[] };
  const keep = new Set(tabs.slice(0, fits).map((t) => t.key));
  if (!keep.has(activeKey) && tabs.some((t) => t.key === activeKey)) {
    keep.delete(tabs[fits - 1].key);
    keep.add(activeKey);
  }
  return {
    shown: tabs.filter((t) => keep.has(t.key)),
    folded: tabs.filter((t) => !keep.has(t.key)),
  };
}

export function TileTabBar({
  tabs: allTabs,
  activeKey,
  onSelect,
  onClose,
  onReorder,
  onNewTab,
  identity,
  controls,
  menuOf,
  idsOf,
  onDragPress,
  dropGap = null,
}: TileTabBarProps) {
  const fit = useTabBarFit();
  const { shown: tabs, folded } = splitFit(allTabs, activeKey, fit.fits);
  const pillRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const drag = useRef<{ from: number; startX: number; rects: (DOMRect | null)[] } | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const activeIdx = tabs.findIndex((t) => t.key === activeKey);
  const stopKey = tabs.some((t) => t.key === focusedKey)
    ? focusedKey
    : (tabs[activeIdx]?.key ?? tabs[0]?.key);
  const active = tabs[activeIdx];
  const activeName = active ? (active.fullName ?? active.name) : "";
  const menu = active && menuOf?.(active.key);
  // The tab whose menu a right-click opened, and where.
  const [tabMenu, setTabMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  // A menu whose tab has left the bar is forgotten, so it does not come back with the tab.
  if (tabMenu && !allTabs.some((t) => t.key === tabMenu.key)) setTabMenu(null);
  const tabMenuItems =
    tabMenu && allTabs.some((t) => t.key === tabMenu.key) && menuOf?.(tabMenu.key);
  const openTabMenu = (key: string, x: number, y: number) => {
    if (menuOf?.(key)) setTabMenu({ key, x, y });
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

  const endDrag = () => {
    drag.current = null;
    setDragOver(null);
    setDragFrom(null);
  };

  return (
    <div
      data-testid="tile-tab-bar"
      className="flex h-8 min-w-0 flex-shrink-0 items-end gap-1 border-b border-border bg-muted/40 pl-1 pr-1 select-none"
      // A press anywhere on the bar belongs to the bar (reorder, its buttons, the tiles' drag of
      // this tile from its empty part), never the drag of a tile around it.
      onPointerDown={(e) => {
        e.stopPropagation();
        const onControl = (e.target as Element).closest("button, a, input, [role='menuitem']");
        if (onDragPress && e.button === 0 && !onControl) onDragPress(e, null);
      }}
      onPointerMove={(e) => {
        const state = drag.current;
        if (!state || Math.abs(e.clientX - state.startX) < 5) return;
        const at = state.rects.findIndex((r) => r && e.clientX >= r.left && e.clientX <= r.right);
        if (at >= 0) setDragOver(at);
      }}
      onPointerUp={() => {
        const state = drag.current;
        if (state && dragOver !== null && dragOver !== state.from)
          // Shown places to the bar's own, past any tabs folded into +N.
          onReorder?.(allTabs.indexOf(tabs[state.from]), allTabs.indexOf(tabs[dragOver]));
        endDrag();
      }}
      onPointerLeave={endDrag}
    >
      <div
        role="tablist"
        aria-label="Tabs in this tile"
        className="flex min-w-0 items-end overflow-hidden"
      >
        {tabs.map((tab, idx) => {
          const isActive = tab.key === activeKey;
          const full = tab.fullName ?? tab.name;
          const Icon = KIND_ICONS[tab.kind];
          const ids = idsOf?.(tab.key);
          return (
            <div
              key={tab.key}
              role="presentation"
              data-tile-tab={tab.key}
              className={`group relative flex min-w-0 items-end ${
                (dragOver === idx && dragFrom !== idx) || dropGap === idx
                  ? "border-l-2 border-accent"
                  : ""
              } ${dropGap === tabs.length && idx === tabs.length - 1 ? "border-r-2 border-accent" : ""}`}
            >
              <button
                ref={(el) => {
                  pillRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                id={ids?.tab}
                aria-controls={ids?.panel}
                aria-selected={isActive}
                aria-label={full}
                aria-haspopup={menuOf?.(tab.key) ? "menu" : undefined}
                title={full}
                tabIndex={tab.key === stopKey ? 0 : -1}
                data-active={isActive ? "true" : "false"}
                className={`flex min-w-0 items-center gap-1.5 pl-2.5 pr-7 text-xs transition-colors ${
                  isActive
                    ? "relative z-10 -mb-px h-7 rounded-t-md border-x border-t border-border bg-background font-medium text-foreground"
                    : "mx-0.5 mb-0.5 h-6 text-muted-foreground hover:rounded-md hover:bg-foreground/5 hover:text-foreground"
                }`}
                onClick={() => onSelect(tab.key)}
                onFocus={() => setFocusedKey(tab.key)}
                onBlur={() => setFocusedKey(null)}
                onKeyDown={(e) => onPillKeyDown(e, tab, idx)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openTabMenu(tab.key, e.clientX, e.clientY);
                }}
                onPointerDown={(e) => {
                  if (e.button === 0 && onDragPress) onDragPress(e, tab.key);
                  else if (e.button === 0 && onReorder) {
                    drag.current = {
                      from: idx,
                      startX: e.clientX,
                      rects: pillRefs.current.map((el) => el?.getBoundingClientRect() ?? null),
                    };
                    setDragFrom(idx);
                  }
                  if (e.button === 1) {
                    e.preventDefault();
                    onClose(tab.key);
                  }
                }}
              >
                <span className="flex flex-shrink-0 items-center" aria-hidden>
                  {tab.icon ?? <Icon size={ICON_SIZE} className="opacity-70" />}
                </span>
                <MiddleTruncate
                  data-tile-tab-name=""
                  text={fit.folders ? tab.name : leafName(tab.name)}
                  className="min-w-0"
                />
                {tab.badge && <span className="flex flex-shrink-0 items-center">{tab.badge}</span>}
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
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onClose(tab.key)}
                className="absolute right-1 bottom-0.5 z-20 flex h-5 w-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground"
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
      </div>
      {folded.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${folded.length} more tabs`}
              data-tile-tab-more=""
              className="mb-0.5 flex h-6 flex-shrink-0 items-center self-center rounded px-1.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            >
              +{folded.length}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {folded.map((tab) => (
              <DropdownMenuItem
                key={tab.key}
                title={tab.fullName ?? tab.name}
                onSelect={() => onSelect(tab.key)}
              >
                {fit.folders ? tab.name : leafName(tab.name)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {tabMenuItems && (
        <DropdownMenu open onOpenChange={(open) => !open && setTabMenu(null)}>
          <DropdownMenuTrigger asChild>
            <span
              aria-hidden
              className="pointer-events-none fixed h-0 w-0"
              style={{ left: tabMenu.x, top: tabMenu.y }}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" data-tile-tab-menu={tabMenu.key}>
            {tabMenuItems}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {onNewTab && (
        <InfoTip label="New tab" side="top">
          <button
            type="button"
            aria-label="New tab"
            aria-haspopup="dialog"
            onClick={onNewTab}
            className="mb-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center self-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          >
            <Plus size={ICON_SIZE} />
          </button>
        </InfoTip>
      )}
      {identity && (
        <span
          data-tile-identity=""
          className="mb-1 flex min-w-0 items-center text-xs text-muted-foreground"
        >
          {identity}
        </span>
      )}
      <div
        data-tile-controls=""
        className="mb-0.5 ml-auto flex flex-shrink-0 items-center gap-0.5 self-center"
      >
        {controls}
        {menu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`More for ${activeName}`}
                className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              >
                <MoreHorizontal size={ICON_SIZE} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
          </DropdownMenu>
        )}
        {active && (
          <button
            type="button"
            aria-label={`Close ${activeName}`}
            onClick={() => onClose(active.key)}
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          >
            <X size={ICON_SIZE} />
          </button>
        )}
      </div>
    </div>
  );
}

/** A folded tile's rail face: its tab's icon and name, drawn down the rail. */
export function TileRailFace({ tab }: { tab: TileTab }) {
  const Icon = KIND_ICONS[tab.kind];
  return (
    <>
      <span className="flex flex-shrink-0 items-center" aria-hidden>
        {tab.icon ?? <Icon size={ICON_SIZE} className="opacity-70" />}
      </span>
      <span data-tile-rail-name="" title={tab.fullName ?? tab.name} className="min-h-0 truncate">
        {leafName(tab.name)}
      </span>
    </>
  );
}
