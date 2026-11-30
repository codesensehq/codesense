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
import { useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { KIND_ICONS } from "@/features/viewer/components/tile-tab-bar";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { useInboxWaiting } from "@/features/shell/lib/inbox-waiting";
import {
  closePinOverlay,
  loadPins,
  openPinOverlay,
  replacePins,
  usePinnedEdge,
} from "@/features/shell/lib/pinned-edge-store";
import { currentWindowLabel, isMainWindow } from "@/shared/lib/current-window";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import { cellsOfTeam, heldCellTabKeys, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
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

/** Whether this window draws the edge: the main window, with the tiles flag on. */
function useEdgeShown(): boolean {
  const [shown, setShown] = useState(false);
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

/** The keys `teamKey`'s tiles show: each tile, and each tab of a tile. */
function usePlacedKeys(teamKey: string): ReadonlySet<string> {
  const root = useViewerStore((s) => selectForegroundTileRoot(s, teamKey));
  const cells = useTileCellTabs((s) => cellsOfTeam(s.byTeam, teamKey));
  return useMemo(() => {
    const leaves = new Set(leafWorkspaceIds(root));
    return new Set([...leaves, ...heldCellTabKeys(cells, (cell) => leaves.has(cell))]);
  }, [root, cells]);
}

/** A pin's accessible name: its name, the Inbox's count, and whether it shows. */
function pinName(key: string, waiting: number | null | undefined, open: boolean): string {
  const parts = [tabFaceOfKey(key).name];
  if (tileKindOf(key) === "inbox" && waiting) parts.push(`${waiting} wait on you`);
  parts.push("pinned");
  if (open) parts.push("open");
  return parts.join(", ");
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
  if (pins.length === 0) return null;
  return (
    <aside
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
            onClick={() => {
              if (isPlaced) onFocusPlaced(key);
              else if (open === key) closePinOverlay();
              else openPinOverlay(key);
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

/** The window's pinned edge, on the right of the window. */
export function PinnedEdge() {
  const shown = useEdgeShown();
  const org = useOrgStore((s) => s.activeOrgSlug);
  const teamKey = useActiveTeamKey();
  const placed = usePlacedKeys(teamKey);
  const waiting = useInboxWaiting(shown);

  useEffect(() => {
    if (!shown || org === null) return;
    void loadPins()
      .then((pins) => seedDefaults(org, pins))
      .catch(() => {});
  }, [shown, org]);

  if (!shown) return null;
  return (
    <PinStrip
      placed={placed}
      onFocusPlaced={(key) => openKeyInTiles(teamKey, key)}
      waiting={waiting}
    />
  );
}
