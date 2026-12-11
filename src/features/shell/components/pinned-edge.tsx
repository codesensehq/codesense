// SPDX-License-Identifier: MIT
/**
 * The right bar's rail: the bar's toggle, then this window's pins as 32 px strips on the right of
 * the window, each with its kind's icon and its name, the Inbox with its count. The pins scroll
 * when they outgrow the window; the toggle stays put. A click shows the pin in the docked bar
 * (`right-bar.tsx`), or over the tiles while the bar is folded; a pinned key that is also placed
 * shows as open, and its strip focuses the placed tile instead.
 *
 * Under the right slot (the bottom is a slot) there is no bar: the rail is the Notes, Inbox and Foreman buttons
 * (`SlotRail`): the Notes, Inbox and Foreman buttons, which open each as a tile in the right area.
 *
 * Main window only, and only with the tiles flag on: a satellite and a flag-off window draw
 * nothing and read no pins.
 */
import { Bot, PanelRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { Badge } from "@/components/ui/badge";
import { openForeman } from "@/features/foreman/open-foreman";
import { useForemanMailWaiting } from "@/features/foreman/use-foreman-mail";
import { InfoTip } from "@/components/ui/tooltip";
import { KIND_ICONS, railNameOf } from "@/features/viewer/components/tile-tab-bar";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { isRightSlot } from "@/features/viewer/lib/terminal-column";
import { registerPinEdge } from "@/features/viewer/lib/pin-edge-slot";
import { fileTileKeyOf, openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { useInboxWaiting } from "@/features/shell/lib/inbox-waiting";
import { useNoTopBar } from "@/features/shell/lib/no-top-bar";
import {
  type NotesState,
  type RailState,
  BAR_FOLDED_TOGGLE,
  closePinOverlay,
  defaultPins,
  emptiedByPerson,
  followPinRewrites,
  loadPins,
  openForemanWherever,
  openInboxWherever,
  openLastPinOverlay,
  pinEdgeRow,
  placedAmong,
  pressNotesButton,
  pressPin,
  replacePins,
  usePinnedEdge,
} from "@/features/shell/lib/pinned-edge-store";
import { useForemanState, useKeyState, useNotesState } from "@/features/shell/lib/notes-state";
import { railLook, railName } from "@/features/shell/lib/rail-look";
import { useBarDocked } from "@/features/shell/lib/right-bar-dock";
import { usePanelVisible } from "@/shared/stores/panel-behaviour";
import { RightBarEdgeHandle } from "./right-bar";
import { isMainWindow } from "@/shared/lib/current-window";
import {
  CODESENSE_DOCS_FOREMAN_PAGE,
  CODESENSE_DOCS_SLUG,
  CODESENSE_DOCS_TEAM,
} from "@/shared/lib/codesense-docs";
import { join } from "@/shared/lib/path";
import { buildTeamKey, useActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { tilesRightSlotEnabled } from "@/shared/lib/tiles-right-slot";
import { useOrgStore } from "@/shared/stores/org-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

/** Pins the defaults into a bar that reads empty, unless the person emptied it themselves. */
async function seedDefaults(org: string, pins: string[]) {
  if (pins.length > 0 || emptiedByPerson(org)) return;
  await replacePins(defaultPins(org));
}

/** Whether this window draws the edge: the main window, with the tiles flag on. Null in the
 *  main window until the flag is read. The edge takes the right pane's place: the workbench
 *  draws the right pane only once this reads false. "slot" while the right slot's setting is on:
 *  the bar steps aside, and only the title bar's Inbox count and the main row's width remain. */
export function usePinnedEdgeShown(): boolean | "slot" | null {
  const [shown, setShown] = useState<boolean | null>(() => (isMainWindow() ? null : false));
  const slot = useViewerStore(isRightSlot);
  const applyLayout = useViewerStore((s) => s.applyLayout);
  useEffect(() => {
    if (!isMainWindow()) return;
    let live = true;
    void (async () => {
      const on = await tilesEnabled();
      // The one place the right slot's setting is applied, before the edge shows. `isRightSlot`
      // also needs the bottom slot, which `useTilesFlag` applies, so until that lands the edge
      // can still read as the bar.
      if (on && (await tilesRightSlotEnabled())) applyLayout({ kind: "rightSlot", on: true });
      if (live) setShown(on);
    })();
    return () => {
      live = false;
    };
  }, [applyLayout]);
  return shown === true && slot ? "slot" : shown;
}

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

/** The tile key of the Foreman's page, which the bar shows it as; null until the CodeSense docs
 *  are connected. */
function foremanPinKey(orgs: ReturnType<typeof useOrgStore.getState>["orgs"]): string | null {
  const docs = orgs.find((o) => o.slug === CODESENSE_DOCS_SLUG);
  return docs
    ? fileTileKeyOf(
        buildTeamKey(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM),
        join(docs.org_root, CODESENSE_DOCS_FOREMAN_PAGE),
      )
    : null;
}

/** A pin's tooltip: its name, and how to close it while it shows in the bar. */
export const pinTip = (name: string, closes: boolean) =>
  closes ? `${name} · click again to close` : name;

/** The folded bar's body over the tiles. */
const overlayBody = (key: string) =>
  document.querySelector<HTMLElement>(`[data-tile-body="${CSS.escape(key)}"]`);

/**
 * While the folded bar is open over the tiles: focus moves into it, Esc closes it with focus
 * going back, and a click or a focus outside it and the rail closes it where focus went. A frame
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

/** The toggle's tooltip while the bar holds no pin: a click pins the defaults again. */
export const EMPTY_BAR_TOGGLE = "Open right bar with Inbox and Notes";

/** The bar's toggle: opens and closes the docked bar, or the folded bar over the tiles. */
function BarToggle() {
  const docked = useBarDocked();
  const folded = usePinnedEdge((s) => s.folded);
  const over = usePinnedEdge((s) => s.folded && s.overlay);
  const empty = usePinnedEdge((s) => s.pins.length === 0);
  const expanded = folded ? over : docked;
  const label = folded
    ? over
      ? "Right bar, open over the tiles"
      : "Right bar, opens over the tiles: window too narrow to dock it"
    : "Right bar";
  const tip = empty
    ? EMPTY_BAR_TOGGLE
    : folded && !over
      ? BAR_FOLDED_TOGGLE
      : expanded
        ? "Close right bar"
        : "Open right bar";
  return (
    <button
      type="button"
      data-right-bar-toggle=""
      aria-label={label}
      aria-expanded={expanded}
      title={tip}
      // Folded, the overlay's focus goes back here.
      onClick={(event) => openLastPinOverlay(event.currentTarget)}
      className={`flex h-[26px] w-[26px] flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        expanded ? "bg-muted text-foreground" : ""
      }`}
    >
      <PanelRight className="h-[15px] w-[15px]" aria-hidden="true" />
    </button>
  );
}

/** The Foreman's button at the rail's foot: it shows the Foreman's page in the bar, pinning it
 *  there first, and a press while it shows closes the bar. A dot says mail waits for the Foreman
 *  with nobody to read it. */
function ForemanPin({
  pinKey,
  placed,
  onFocusPlaced,
  shows,
}: {
  pinKey: string | null;
  placed: ReadonlySet<string>;
  onFocusPlaced(key: string): void;
  shows: boolean;
}) {
  const mail = useForemanMailWaiting(true);
  const isPlaced = pinKey !== null && placed.has(pinKey);
  const press = async (from: HTMLElement) => {
    // Until the CodeSense docs are connected there is no page: this says so.
    if (pinKey === null) return void openForeman();
    if (isPlaced) return onFocusPlaced(pinKey);
    if (!usePinnedEdge.getState().pins.includes(pinKey) && (await pinTile(pinKey)) !== "pinned")
      return;
    pressPin(pinKey, from);
  };
  const name = ["Foreman", ...(mail ? ["mail waits"] : []), ...(shows ? ["open"] : [])].join(", ");
  return (
    <InfoTip label={pinTip("Foreman", shows && !isPlaced)} side="left">
      <button
        type="button"
        data-foreman-pin=""
        aria-label={name}
        aria-pressed={shows}
        onClick={(event) => void press(event.currentTarget)}
        className={`relative flex h-[26px] w-[26px] flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          shows ? "bg-muted text-foreground" : ""
        }`}
      >
        <Bot className="h-[15px] w-[15px]" aria-hidden="true" />
        {mail && (
          <span
            data-foreman-dot=""
            aria-hidden="true"
            className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-needs-ink ring-2 ring-background"
          />
        )}
      </button>
    </InfoTip>
  );
}

/** The bar's rail: its toggle, then one strip per pin, in order. The rail draws with no pins too,
 *  so its toggle is always the way back to an emptied bar. */
export function PinStrip({ placed, onFocusPlaced, waiting }: PinStripProps) {
  const pins = usePinnedEdge((s) => s.pins);
  const selected = usePinnedEdge((s) => s.open);
  const over = usePinnedEdge((s) => s.folded && s.overlay);
  const docked = useBarDocked();
  // The pin the bar shows now, docked or over the tiles.
  const open = docked || over ? selected : null;
  // An F6 stop between the tiles and the strip.
  const landmarkRef = useLandmark("pinned-edge");
  const edge = useRef<HTMLElement | null>(null);
  const orgs = useOrgStore((s) => s.orgs);
  // The Foreman has its own button at the rail's foot, so its pin is not listed twice.
  const foreman = useMemo(() => foremanPinKey(orgs), [orgs]);
  const edgeRef = useCallback(
    (el: HTMLElement | null) => {
      edge.current = el;
      landmarkRef(el);
    },
    [landmarkRef],
  );
  useOverlayFocus(over ? selected : null, edge);
  return (
    <aside
      ref={edgeRef}
      role="complementary"
      aria-label="Pinned"
      data-testid="pinned-edge"
      className="flex w-8 flex-shrink-0 flex-col items-center gap-1 border-l border-border bg-background py-1.5"
    >
      <BarToggle />
      {pins.length > 0 && <hr role="presentation" className="w-4 flex-shrink-0 border-border" />}
      <div
        data-pin-list=""
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto"
      >
        {pins.map((key) => {
          if (key === foreman) return null;
          const face = tabFaceOfKey(key);
          const Icon = KIND_ICONS[face.kind];
          const isPlaced = placed.has(key);
          const shows = isPlaced || open === key;
          const badge = tileKindOf(key) === "inbox" && waiting ? waiting : null;
          return (
            <InfoTip
              key={key}
              label={pinTip(railNameOf(face), open === key && !isPlaced)}
              side="left"
            >
              <button
                type="button"
                data-pin={key}
                aria-label={pinName(key, waiting, shows)}
                aria-pressed={shows}
                onClick={(event) => {
                  if (isPlaced) onFocusPlaced(key);
                  // Safari does not focus a clicked button: focus goes back to this pin.
                  else pressPin(key, event.currentTarget);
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
              </button>
            </InfoTip>
          );
        })}
      </div>
      <ForemanPin
        pinKey={foreman}
        placed={placed}
        onFocusPlaced={onFocusPlaced}
        shows={foreman !== null && (placed.has(foreman) || open === foreman)}
      />
    </aside>
  );
}

/**
 * Pins `tileKey` to this window's right bar, in one write, and resolves `"pinned"` once kept. A
 * key already pinned stays as it is. Nothing is pinned in a satellite, with the tiles flag off,
 * or when the store refuses the write (a full bar says so on the status line). The caller
 * removes a placed tile from the tree and records the change.
 */
export async function pinTile(tileKey: string): Promise<"pinned" | "cancelled"> {
  if (!isMainWindow() || !(await tilesEnabled())) return "cancelled";
  try {
    // The list is built on the stored pins, never on what the bar last read: that may not be
    // read yet, may have failed, or may be another org's.
    const stored = await loadPins();
    if (stored.includes(tileKey)) return "pinned";
    return (await replacePins([...stored, tileKey])) ? "pinned" : "cancelled";
  } catch {
    return "cancelled";
  }
}

/** The Inbox's count in the title bar, while the Inbox is neither placed nor pinned, so it never
 *  hides; a click opens the Inbox in the tiles. Main window only, with the tiles flag on. Under
 *  the right slot there is no bar, so a pinned Inbox counts here too. */
export function InboxTitleCount() {
  const edge = usePinnedEdgeShown();
  const shown = edge === true || edge === "slot";
  const org = useOrgStore((s) => s.activeOrgSlug);
  const teamKey = useActiveTeamKey();
  const inbox = org === null ? null : `inbox:${org}`;
  // Nothing is read while the edge does not show.
  const inboxKeys = useMemo(() => (inbox === null || !shown ? [] : [inbox]), [inbox, shown]);
  const placed = usePlacedAmong(teamKey, inboxKeys);
  const pinned = usePinnedEdge((s) => edge !== "slot" && inbox !== null && s.pins.includes(inbox));
  // Until the pins are read, a pinned Inbox would look away and draw here, then move to the bar.
  const pinsKnown = usePinnedEdge((s) => edge === "slot" || s.loaded);
  const away = shown && pinsKnown && inbox !== null && !pinned && !placed.has(inbox);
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

/** A rail button's tooltip, for each state. */
const RAIL_TIPS = {
  notes: { closed: "Open Notes", elsewhere: "Show Notes", focused: "Close Notes" },
  inbox: { closed: "Open Inbox", elsewhere: "Show Inbox", focused: "Inbox" },
  foreman: { closed: "Open Foreman", elsewhere: "Show Foreman", focused: "Foreman" },
} as const;

/** One button of the slim rail: an outline icon in `state`'s look (`railLook`), named for where a
 *  press opens it, with the state said in its description. */
function RailButton({
  tile,
  state,
  Icon,
  onPress,
  onPointerDown,
  extra,
  description,
  testAttrs,
}: {
  tile: "notes" | "inbox" | "foreman";
  state: RailState;
  Icon: typeof Bot;
  onPress(): void;
  onPointerDown?(): void;
  /** Drawn on the button after its icon (a mail dot). */
  extra?: ReactNode;
  /** What else the button says after its state. */
  description?: string;
  testAttrs?: Record<string, string>;
}) {
  const look = railLook(state);
  const label = tile[0]?.toUpperCase() + tile.slice(1);
  return (
    <div className="relative flex w-full flex-shrink-0 justify-center">
      <InfoTip label={RAIL_TIPS[tile][state]} side="left">
        <button
          type="button"
          data-rail-button={tile}
          data-rail-state={state}
          {...testAttrs}
          aria-label={railName(label)}
          aria-description={[look.description, description].filter(Boolean).join(", ")}
          aria-pressed={look.pressed}
          onPointerDown={onPointerDown}
          onClick={onPress}
          className={`relative flex h-[26px] w-[26px] flex-col items-center justify-center rounded-md hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${look.icon}`}
        >
          <Icon className="h-[15px] w-[15px]" aria-hidden="true" />
          {look.dot && (
            <span
              data-rail-dot=""
              aria-hidden="true"
              className="absolute bottom-px left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-accent"
            />
          )}
          {extra}
        </button>
      </InfoTip>
      {look.bar && (
        <span
          data-rail-bar=""
          aria-hidden="true"
          className="absolute inset-y-0 right-0 w-0.5 bg-accent"
        />
      )}
    </div>
  );
}

/** Under the right slot, the slim rail on the right of the window: the Notes, Inbox and Foreman
 *  buttons. With no top bar the Inbox is the nav header's "Inbox N" alone, so the rail draws none. The right area is a workspace, so each is a tile in it, and its button opens it there
 *  (or focuses it where it is open). Notes closes while it is the focused tile; the Inbox and the
 *  Foreman only come to the front. */
function SlotRail() {
  const teamKey = useActiveTeamKey();
  const org = useOrgStore((s) => s.activeOrgSlug);
  const notes = useNotesState(teamKey);
  const inbox = useKeyState(teamKey, `inbox:${org}`);
  const foreman = useForemanState();
  const mail = useForemanMailWaiting(true);
  const noTopBar = useNoTopBar();
  const waiting = useInboxWaiting(!noTopBar);
  const landmarkRef = useLandmark("pinned-edge");
  // A press moves focus onto the button before its click lands, which would read a focused Notes
  // as one open elsewhere: the press acts on what the button showed when the pointer went down.
  const downState = useRef<NotesState | null>(null);
  return (
    <aside
      ref={landmarkRef}
      role="complementary"
      aria-label="Pinned"
      data-testid="pinned-edge"
      className="flex w-8 flex-shrink-0 flex-col items-center gap-1 border-l border-border bg-background py-1.5"
    >
      <RailButton
        tile="notes"
        state={notes}
        Icon={KIND_ICONS.notes}
        testAttrs={{ "data-notes-button": "", "data-notes-state": notes }}
        onPointerDown={() => (downState.current = notes)}
        onPress={() => {
          pressNotesButton(teamKey, downState.current ?? notes);
          downState.current = null;
        }}
      />
      {!noTopBar && (
        <RailButton
          tile="inbox"
          state={inbox}
          Icon={KIND_ICONS.inbox}
          description={waiting ? `${waiting} wait on you` : undefined}
          onPress={() => openInboxWherever(teamKey)}
        />
      )}
      <RailButton
        tile="foreman"
        state={foreman}
        Icon={Bot}
        description={mail ? "mail waits" : undefined}
        extra={
          mail && (
            <span
              data-foreman-dot=""
              aria-hidden="true"
              className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-needs-ink ring-2 ring-background"
            />
          )
        }
        onPress={() => void openForemanWherever()}
      />
    </aside>
  );
}

/** Under the right slot: the rail while the right area shows. Folded, it draws no icons
 *  (SV-TW-331): the right slot's own edge (`right-slot-edge` in the workbench) is the way back. */
function SlotEdge() {
  return usePanelVisible("right") ? <SlotRail /> : null;
}

/** The window's edge, on the right of the window: the bar's rail, or under the right slot the
 *  Notes rail. */
export function PinnedEdge() {
  const edge = usePinnedEdgeShown();
  const org = useOrgStore((s) => s.activeOrgSlug);
  if (edge === "slot") return org === null ? null : <SlotEdge />;
  return <BarEdge shown={edge === true} />;
}

/** The right bar's rail, drawn while `shown` and the right pane is open: hidden (⌘J, the ▾ panel
 *  menu), the pane shows no icons at all (SV-TW-331), and ⌘J or the menu is the way back. */
function BarEdge({ shown }: { shown: boolean }) {
  const org = useOrgStore((s) => s.activeOrgSlug);
  const teamKey = useActiveTeamKey();
  const paneOpen = useViewerStore((s) => s.rightPaneOpen);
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

  // With no org there are no pins to read or keep, so there is no rail and no toggle.
  if (!shown || org === null) return null;
  // Folded, the pane draws no icons (SV-TW-331): only the edge handle that brings it back.
  if (!paneOpen) return <RightBarEdgeHandle />;
  return (
    <PinStrip
      placed={placed}
      onFocusPlaced={(key) => openKeyInTiles(teamKey, key)}
      waiting={waiting}
    />
  );
}
