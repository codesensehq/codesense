// SPDX-License-Identifier: MIT
/**
 * The live tile drag on screen: the zones of the tile under the pointer, drawn from the kit's
 * bands (`EDGE_BANDS`, `CENTRE_BAND`) so the zone lit is the zone the drop takes, and the ghost
 * naming what is dragged. The live zone is drawn as the space the drop takes (`landingRect`: the
 * half of the tile toward its edge, or the whole tile for a join or swap), outlined and labelled;
 * the tile's other zones are their dimmed bands, where to aim; a side the drag can't drop on is
 * not drawn. The hit-testing is the bands' alone: only what is drawn for the live zone differs.
 * The landing outline is one element for the drag's life, so it slides from zone to zone, and
 * cuts with Reduce Motion on. A one-tab tile's drag draws the pinned edge too, dimmed until the
 * pointer reaches it, then lit; the status line says what it does, as the band is too narrow to.
 * A file's drag with the file area closed draws a band in the top row where the area will open,
 * dimmed the same way, and once lit the landing outline of the area.
 * It reads only the drag's own state, so a move redraws this layer and never a tile. Nothing here
 * takes pointer input.
 */
import { useTileDragView } from "@/features/viewer/lib/tile-drag-state";
import {
  bandRect,
  CENTRE_BAND,
  EDGE_BANDS,
  landingRect,
  zoneLabel,
  type TileDropSide,
  type ZoneRect,
} from "@/shared/tiling/zones";

const BANDS: readonly { side: TileDropSide; band: Parameters<typeof bandRect>[1] }[] = [
  ...EDGE_BANDS.map((band) => ({ side: band.side, band })),
  { side: "center", band: CENTRE_BAND },
];

const boxStyle = (r: ZoneRect) => ({ left: r.left, top: r.top, width: r.width, height: r.height });

const ZONE_CLASS = "absolute flex items-center justify-center rounded border-2 text-xs font-medium";
const LIVE_CLASS = "border-accent bg-accent/30 text-foreground";
const DIM_CLASS = "border-accent/30 bg-accent/10 text-transparent";
/** The landing outline: a lighter fill than a band, as it covers half a tile or all of it, and a
 *  short slide between zones that Reduce Motion turns off. */
const LANDING_CLASS =
  "border-transparent bg-accent/[0.12] text-foreground transition-[left,top,width,height] duration-150 ease-out motion-reduce:transition-none";
/** The 2 px accent line on the landing's edge: the tile's own edge the dragged tab goes beside, or
 *  all four sides for a join or swap. */
const LANDING_EDGE: Record<TileDropSide, string> = {
  left: "border-l-accent",
  right: "border-r-accent",
  top: "border-t-accent",
  bottom: "border-b-accent",
  center: "border-accent",
};

export function TileDragLayer() {
  const view = useTileDragView();
  if (!view) return null;
  const { source, zone, tiles, point, name, pinEdge, areaBand } = view;
  const tile = zone && tiles.find((t) => t.id === zone.tileId);
  return (
    <div data-tile-drag-layer="" aria-hidden className="pointer-events-none fixed inset-0 z-50">
      {tile &&
        BANDS.filter(({ side }) => side !== zone.side && !tile.disabledSides?.includes(side)).map(
          ({ side, band }) => (
            <div
              key={side}
              data-drop-zone={side}
              data-live="false"
              className={`${ZONE_CLASS} ${DIM_CLASS}`}
              style={boxStyle(bandRect(tile.rect, band))}
            />
          ),
        )}
      {tile && (
        <div
          key="landing"
          data-drop-zone={zone.side}
          data-drop-landing=""
          data-live="true"
          className={`${ZONE_CLASS} ${LANDING_CLASS} ${LANDING_EDGE[zone.side]}`}
          style={boxStyle(landingRect(tile.rect, zone.side))}
        >
          {zoneLabel(zone)}
        </div>
      )}
      {tile && zone.side !== "center" && source.kind !== "tile" && (
        <div
          data-new-group=""
          className="absolute rounded border-2 border-dashed border-accent px-1 text-[10px] font-semibold uppercase tracking-wide text-accent"
          style={boxStyle(landingRect(tile.rect, zone.side))}
        >
          New group
        </div>
      )}
      {pinEdge && (
        <div
          data-pin-edge-zone=""
          data-live={pinEdge.live ? "true" : "false"}
          title={pinEdge.label}
          className={`${ZONE_CLASS} ${pinEdge.live ? LIVE_CLASS : DIM_CLASS}`}
          style={boxStyle(pinEdge.rect)}
        >
          {pinEdge.live && "Pin"}
        </div>
      )}
      {areaBand && (
        <div
          data-area-drop-band=""
          data-live={areaBand.live ? "true" : "false"}
          className={`${ZONE_CLASS} ${areaBand.live ? LIVE_CLASS : DIM_CLASS}`}
          style={boxStyle(areaBand.rect)}
        >
          {areaBand.live && areaBand.label}
        </div>
      )}
      {areaBand?.landing && (
        <div
          data-area-landing=""
          className={`${ZONE_CLASS} ${LANDING_CLASS}`}
          style={boxStyle(areaBand.landing)}
        />
      )}
      <div
        data-tile-drag-ghost=""
        className="absolute max-w-56 cursor-move truncate rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground opacity-80 shadow-md"
        style={{ left: point.x + 12, top: point.y + 12 }}
      >
        {name}
      </div>
    </div>
  );
}
