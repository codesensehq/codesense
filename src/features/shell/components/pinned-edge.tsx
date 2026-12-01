// SPDX-License-Identifier: MIT
/**
 * The pinned edge: this window's pins, up to three, as 32 px strips on the right of the window,
 * each with its kind's icon and its name, the Inbox with its count. A click opens the pin's
 * overlay over the right of the tiles; a pinned key that is also placed shows as open, and its
 * strip focuses the placed tile instead.
 *
 * Main window only, and only with the tiles flag on: a satellite and a flag-off window draw
 * nothing and read no pins.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

import { Badge } from "@/components/ui/badge";
import { KIND_ICONS } from "@/features/viewer/components/tile-tab-bar";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { registerPinEdge } from "@/features/viewer/lib/pin-edge-slot";
import { openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { useInboxWaiting } from "@/features/shell/lib/inbox-waiting";
import {
  chooseUnpin,
  closePinOverlay,
  followPinRewrites,
  loadPins,
  openPinOverlay,
  PIN_LIMIT,
  pinEdgeRow,
  placedAmong,
  replacePins,
  usePinnedEdge,
} from "@/features/shell/lib/pinned-edge-store";
import { currentWindowLabel, isMainWindow } from "@/shared/lib/current-window";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

/** The defaults a window's first flag-on launch pins: its org's Inbox and the scratch Notes. */
const defaultPins = (org: string) => [`inbox:${org}`, "notes:scratch"];

/** Where a window records that its org's defaults were seeded. The store reads an absent entry
 *  and an empty one alike, so the record is what keeps an emptied edge empty. */
const seededKey = (org: string) => `codesense.pinned-edge.seeded:${org}:${currentWindowLabel()}`;

/** Seeds the defaults once, at the first flag-on launch: an existing entry is kept, even an
 *  empty one. */
async function seedDefaults(org: string, pins: string[]) {
  const key = seededKey(org);
  if (localStorage.getItem(key) !== null) return;
  if (pins.length === 0 && !(await replacePins(defaultPins(org)))) return;
  localStorage.setItem(key, "1");
}

/** Whether this window draws the edge: the main window, with the tiles flag on. Null in the
 *  main window until the flag is read. The edge takes the right pane's place: the workbench
 *  draws the right pane only once this reads false. */
export function usePinnedEdgeShown(): boolean | null {
  const [shown, setShown] = useState<boolean | null>(() => (isMainWindow() ? null : false));
  useEffect(() => {
    if (!isMainWindow()) return;
    let live = true;
    void tilesEnabled().then((on) => live && setShown(on));
    return () => {
      live = false;
    };
  }, []);
  return shown;
}

const useEdgeShown = () => usePinnedEdgeShown() === true;

/** Which of `keys` `teamKey`'s tiles show, as a tile or as a tab of one. Each store's selector
 *  returns a string, so a tree, tab or focus change that places or unplaces none of `keys`
 *  re-renders nothing. */
function usePlacedAmong(teamKey: string, keys: readonly string[]): ReadonlySet<string> {
  // Each of `keys` a cell holds as a tab, with that cell, as `cell\tkey` lines.
  const held = useTileCellTabs((s) => {
    const lines: string[] = [];
    for (const [cell, tabs] of cellsOfTeam(s.byTeam, teamKey))
      for (const key of keys) if (tabs.keys.includes(key)) lines.push(`${cell}\t${key}`);
    return lines.join("\n");
  });
  const placed = useViewerStore((s) => {
    if (keys.length === 0) return "";
    const leaves = new Set(leafWorkspaceIds(selectForegroundTileRoot(s, teamKey)));
    const tabs =
      held === "" ? [] : held.split("\n").map((line) => line.split("\t") as [string, string]);
    return placedAmong(keys, leaves, tabs).join("\n");
  });
  return useMemo(() => new Set(placed === "" ? [] : placed.split("\n")), [placed]);
}

/** A pin's accessible name: its name, the Inbox's count, and whether it shows. */
function pinName(key: string, waiting: number | null | undefined, open: boolean): string {
  const parts = [tabFaceOfKey(key).name];
  if (tileKindOf(key) === "inbox" && waiting) parts.push(`${waiting} wait on you`);
  parts.push("pinned");
  if (open) parts.push("open");
  return parts.join(", ");
}

/** The open overlay's body in the tile host. */
const overlayBody = (key: string) =>
  document.querySelector<HTMLElement>(`[data-tile-body="${CSS.escape(key)}"]`);

/**
 * While a pin's overlay is open: focus moves into it, Esc collapses it with focus going back, and
 * a click or a focus outside the overlay and the edge collapses it where focus went. A frame
 * takes the pointer from the page, so a click into one outside is seen as the window losing focus
 * to it.
 */
function useOverlayFocus(open: string | null, edge: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (open === null) return;
    const inside = (node: unknown) =>
      node instanceof Node && !!(overlayBody(open)?.contains(node) || edge.current?.contains(node));
    // The host shows the overlay in the same commit, so its body takes focus now.
    overlayBody(open)?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const active = document.activeElement;
      if (active !== document.body && !inside(active)) return;
      event.preventDefault();
      closePinOverlay();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!inside(event.target)) closePinOverlay({ restoreFocus: false });
    };
    let check = 0;
    const onBlur = () => {
      check = window.setTimeout(() => {
        const active = document.activeElement;
        if (active instanceof HTMLIFrameElement && !inside(active))
          closePinOverlay({ restoreFocus: false });
      });
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.clearTimeout(check);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, edge]);
}

interface PinStripProps {
  /** The keys the window's tiles show: such a pin shows as open and focuses its tile. */
  placed: ReadonlySet<string>;
  /** Focuses a placed key's tile. */
  onFocusPlaced(key: string): void;
  /** The Inbox items waiting on the person, for the Inbox pin's badge. */
  waiting?: number | null;
}

/** The edge's strips, one per pin, in order. */
export function PinStrip({ placed, onFocusPlaced, waiting }: PinStripProps) {
  const pins = usePinnedEdge((s) => s.pins);
  const open = usePinnedEdge((s) => s.open);
  // An F6 stop between the tiles and the strip while the edge holds a pin.
  const landmarkRef = useLandmark("pinned-edge", pins.length > 0);
  const edge = useRef<HTMLElement | null>(null);
  const edgeRef = useCallback(
    (el: HTMLElement | null) => {
      edge.current = el;
      landmarkRef(el);
    },
    [landmarkRef],
  );
  useOverlayFocus(open, edge);
  if (pins.length === 0) return null;
  return (
    <aside
      ref={edgeRef}
      role="complementary"
      aria-label="Pinned"
      data-testid="pinned-edge"
      className="flex w-8 flex-shrink-0 flex-col items-center gap-1 border-l border-border bg-background py-1.5"
    >
      {pins.map((key) => {
        const face = tabFaceOfKey(key);
        const Icon = KIND_ICONS[face.kind];
        const isPlaced = placed.has(key);
        const shows = isPlaced || open === key;
        const badge = tileKindOf(key) === "inbox" && waiting ? waiting : null;
        return (
          <button
            key={key}
            type="button"
            data-pin={key}
            aria-label={pinName(key, waiting, shows)}
            aria-pressed={shows}
            title={face.fullName ?? face.name}
            onClick={(event) => {
              if (isPlaced) onFocusPlaced(key);
              else if (open === key) closePinOverlay();
              // Safari does not focus a clicked button: focus goes back to this pin.
              else openPinOverlay(key, event.currentTarget);
            }}
            className={`flex w-[26px] flex-col items-center gap-2 rounded-md pt-2 pb-2.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              shows ? "bg-muted text-foreground" : ""
            }`}
          >
            <Icon className="h-[15px] w-[15px]" aria-hidden="true" />
            {badge !== null && (
              <Badge tone="needs" data-pin-badge="">
                {badge}
              </Badge>
            )}
            <span
              data-pin-caption=""
              className="max-h-40 truncate text-sm text-foreground [writing-mode:vertical-rl]"
            >
              {face.name}
            </span>
          </button>
        );
      })}
    </aside>
  );
}

/**
 * Pins `tileKey` to this window's edge, in one write. With the edge full it asks which pin to
 * unpin first and resolves once that closes: `"pinned"` on a pick, `"cancelled"` on a cancel. A
 * key already pinned stays as it is. Nothing is pinned in a satellite, with the tiles flag off,
 * or when the store refuses the write. The caller removes a placed tile from the tree and
 * records the change.
 */
export async function pinTile(tileKey: string): Promise<"pinned" | "cancelled"> {
  if (!isMainWindow() || !(await tilesEnabled())) return "cancelled";
  try {
    // The list is built on the stored pins, never on what the edge last read: that may not be
    // read yet, may have failed, or may be another org's.
    const stored = await loadPins();
    if (stored.includes(tileKey)) return "pinned";
    let unpin: string | null = null;
    if (stored.length >= PIN_LIMIT) {
      unpin = await chooseUnpin(tileKey);
      if (unpin === null) return "cancelled";
    }
    // Read again: the pins may have changed while the chooser asked.
    const kept = (await loadPins()).filter((key) => key !== unpin && key !== tileKey);
    if (kept.length >= PIN_LIMIT) return "cancelled";
    return (await replacePins([...kept, tileKey])) ? "pinned" : "cancelled";
  } catch {
    return "cancelled";
  }
}

/** "Pinned holds 3": which pin to unpin so another can be pinned. Its rows are menu items; the
 *  arrows move between them, Enter picks one and Esc cancels. Focus goes back on close. */
function UnpinChooser() {
  const chooser = usePinnedEdge((s) => s.chooser);
  const pins = usePinnedEdge((s) => s.pins);
  const menu = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!chooser) return;
    const from = document.activeElement;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, [chooser]);

  if (!chooser) return null;
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      items[(at + step + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      items[at]?.click();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      chooser.settle(null);
    }
  };
  return (
    <div
      ref={menu}
      role="menu"
      aria-label={`Pinned holds ${PIN_LIMIT}`}
      onKeyDown={onKeyDown}
      className="fixed top-12 right-10 z-50 w-72 rounded-md border border-border bg-popover p-1.5 text-sm text-popover-foreground shadow-md"
    >
      <div className="px-2 pt-1.5 pb-1 text-xs font-semibold text-muted-foreground">
        Unpin one to pin {tabFaceOfKey(chooser.key).name}:
      </div>
      {pins.map((key) => {
        const face = tabFaceOfKey(key);
        const Icon = KIND_ICONS[face.kind];
        return (
          <button
            key={key}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-label={`Unpin ${face.name}`}
            onClick={() => chooser.settle(key)}
            className="flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-0.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
          >
            <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{face.name}</span>
            <span className="text-xs text-muted-foreground">Unpin</span>
          </button>
        );
      })}
      <hr className="my-1 border-border" />
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        onClick={() => chooser.settle(null)}
        className="flex min-h-7 w-full items-center rounded-md px-2 py-0.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
      >
        Cancel
      </button>
    </div>
  );
}

/** The Inbox's count in the title bar, while the Inbox is neither placed nor pinned, so it never
 *  hides; a click opens the Inbox in the tiles. Main window only, with the tiles flag on. */
export function InboxTitleCount() {
  const shown = useEdgeShown();
  const org = useOrgStore((s) => s.activeOrgSlug);
  const teamKey = useActiveTeamKey();
  const inbox = org === null ? null : `inbox:${org}`;
  // Nothing is read while the edge does not show.
  const inboxKeys = useMemo(() => (inbox === null || !shown ? [] : [inbox]), [inbox, shown]);
  const placed = usePlacedAmong(teamKey, inboxKeys);
  const pinned = usePinnedEdge((s) => inbox !== null && s.pins.includes(inbox));
  const away = shown && inbox !== null && !pinned && !placed.has(inbox);
  const waiting = useInboxWaiting(away);
  if (!away || !waiting) return null;
  return (
    <button
      type="button"
      aria-label={`Inbox, ${waiting} wait on you`}
      title={`Inbox, ${waiting} wait on you`}
      onClick={() => openKeyInTiles(teamKey, inbox)}
      className="flex h-7 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <KIND_ICONS.inbox className="h-3.5 w-3.5" aria-hidden="true" />
      <Badge tone="needs">{waiting}</Badge>
    </button>
  );
}

/** The window's pinned edge, on the right of the window. */
export function PinnedEdge() {
  const shown = useEdgeShown();
  const org = useOrgStore((s) => s.activeOrgSlug);
  const teamKey = useActiveTeamKey();
  const pins = usePinnedEdge((s) => s.pins);
  const placed = usePlacedAmong(teamKey, pins);
  // The pin's badge reads the count only while the Inbox is pinned; the title bar's count reads
  // it only while it is not, so one read serves either.
  const inboxPinned = org !== null && pins.includes(`inbox:${org}`);
  const waiting = useInboxWaiting(shown && inboxPinned);

  // The tile menu's Pinned edge row shows while the edge does.
  useEffect(
    () => (shown ? registerPinEdge({ row: pinEdgeRow, pin: pinTile }) : undefined),
    [shown],
  );

  useEffect(() => {
    if (!shown || org === null) return;
    void loadPins()
      .then((pins) => seedDefaults(org, pins))
      .catch(() => {});
    return followPinRewrites(org);
  }, [shown, org]);

  if (!shown) return null;
  return (
    <>
      <PinStrip
        placed={placed}
        onFocusPlaced={(key) => openKeyInTiles(teamKey, key)}
        waiting={waiting}
      />
      <UnpinChooser />
    </>
  );
}
