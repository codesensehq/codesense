// SPDX-License-Identifier: MIT
/**
 * The live tile drag on screen: the zones of the tile under the pointer, drawn from the kit's
 * bands (`EDGE_BANDS`, `CENTRE_BAND`) so the zone lit is the zone the drop takes, and the ghost
 * naming what is dragged. The live zone is solid with its label; the tile's other zones are
 * dimmed; a side the drag can't drop on is not drawn. A one-tab tile's drag draws the pinned
 * edge too, dimmed until the pointer reaches it, then lit; the status line says what it does,
 * as the band is too narrow to. It reads only the drag's own state, so a
 * move redraws this layer and never a tile. Nothing here takes pointer input.
 */
import { useTileDragView } from "@/features/viewer/lib/tile-drag-state";
import {
  bandRect,
  CENTRE_BAND,
  EDGE_BANDS,
  zoneLabel,
  type TileDropSide,
  type ZoneRect,
} from "@/shared/tiling/zones";

const BANDS: readonly { side: TileDropSide; band: Parameters<typeof bandRect>[1] }[] = [
  ...EDGE_BANDS.map((band) => ({ side: band.side, band })),
  { side: "center", band: CENTRE_BAND },
];

const boxStyle = (r: ZoneRect) => ({ left: r.left, top: r.top, width: r.width, height: r.height });

export function TileDragLayer() {
  const view = useTileDragView();
  if (!view) return null;
  const { zone, tiles, point, name, pinEdge } = view;
  const tile = zone && tiles.find((t) => t.id === zone.tileId);
  return (
    <div data-tile-drag-layer="" aria-hidden className="pointer-events-none fixed inset-0 z-50">
      {tile &&
        BANDS.filter(({ side }) => !tile.disabledSides?.includes(side)).map(({ side, band }) => {
          const live = side === zone.side;
          return (
            <div
              key={side}
              data-drop-zone={side}
              data-live={live ? "true" : "false"}
              className={`absolute flex items-center justify-center rounded border-2 text-xs font-medium ${
                live
                  ? "border-accent bg-accent/30 text-foreground"
                  : "border-accent/30 bg-accent/10 text-transparent"
              }`}
              style={boxStyle(bandRect(tile.rect, band))}
            >
              {live && zoneLabel(zone)}
            </div>
          );
        })}
      {pinEdge && (
        <div
          data-pin-edge-zone=""
          data-live={pinEdge.live ? "true" : "false"}
          title={pinEdge.label}
          className={`absolute flex items-center justify-center rounded border-2 text-xs font-medium ${
            pinEdge.live
              ? "border-accent bg-accent/30 text-foreground"
              : "border-accent/30 bg-accent/10 text-transparent"
          }`}
          style={boxStyle(pinEdge.rect)}
        >
          {pinEdge.live && "Pin"}
        </div>
      )}
      <div
        data-tile-drag-ghost=""
        className="absolute max-w-56 truncate rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground shadow-md"
        style={{ left: point.x + 12, top: point.y + 12 }}
      >
        {name}
      </div>
    </div>
  );
}
