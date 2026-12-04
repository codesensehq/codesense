// SPDX-License-Identifier: MIT
/**
 * One slot area of the window: it registers itself (`slot-areas.ts`) while mounted and draws the
 * scope the registry gives it through the one tile host every window uses (`TileHostMount`).
 *
 * - The primary area draws the team's foreground with the host's defaults: the window's `main`
 *   region, the `tiles` stop, the pinned edge and the main row's body layer, inside the
 *   foreground's chrome (`ForegroundChrome`). With no team it still mounts the host, empty, as
 *   the window always has.
 * - Any other area draws its bound workspace in its own region and stop, with its own body layer
 *   and no edge, or, with nothing bound, the slot's empty state under its own stop. Nothing can
 *   bind one yet, so that empty state offers nothing.
 *
 * The code is the same for every area: nothing here names one, and every place that shows a
 * workspace mounts this component. Its frame (the strip, the no-workspace line) is `SlotFrame`'s,
 * which gives it its area's id: it draws only inside one. Its F6 stop follows from that id and
 * whether it is primary (`areaLandmark`).
 */
import { useLayoutEffect, useState } from "react";

import { TileHostMount } from "@/features/shell/components/tile-host-mount";
import { TerminalEmptyState } from "@/features/viewer/components/terminal-empty-state";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";

import { ForegroundChrome } from "./foreground-chrome";
import {
  areaLandmark,
  areaScope,
  registerSlotArea,
  useSlotAreas,
  type SlotArea,
} from "./slot-areas";
import { useFrameArea } from "./slot-frame";

export function WorkspaceSlot({
  primary = false,
  teamKey,
  shown = true,
}: {
  primary?: boolean;
  /** The team the window shows: the primary area draws its foreground. */
  teamKey: string | null;
  /** Whether its tile host mounts: while its place shows. */
  shown?: boolean;
}) {
  const area = useFrameArea();
  const landmark = areaLandmark(area, primary);
  useLayoutEffect(() => registerSlotArea({ id: area, primary }), [area, primary]);
  // The primary area's scope is the team's from its first draw; its registration lands after.
  const scope = useSlotAreas((s) => (primary ? teamKey : areaScope(s, area, teamKey)));
  const [bodyLayer, setBodyLayer] = useState<HTMLElement | null>(null);
  // With main's slot off, the bottom is the one area and draws as it always has: no area tag and
  // no column of its own.
  const areas = useViewerStore(isMainSlot);
  if (!primary && !shown) return null;
  if (!primary && !scope) return <AreaEmptyState landmark={landmark} />;
  const host = (
    <TileHostMount
      scope={scope}
      landmark={landmark}
      {...(primary ? {} : { role: "region" as const, bodyLayer, edge: false })}
    />
  );
  if (primary) {
    return (
      <ForegroundChrome teamKey={teamKey} shown={shown} column={areas}>
        {areas ? (
          <div data-tile-area={area} className="contents">
            {host}
          </div>
        ) : (
          host
        )}
      </ForegroundChrome>
    );
  }
  return (
    <div data-tile-area={area} className="relative min-h-0 flex-1">
      {host}
      <div
        ref={setBodyLayer}
        data-tile-body-layer=""
        className="pointer-events-none absolute inset-0 z-0"
      />
    </div>
  );
}

/** An area with nothing to show: the slot's empty state, its own F6 stop. It offers no action:
 *  the workspace picker opens into the primary area, never this one. */
function AreaEmptyState({ landmark }: { landmark: SlotArea["landmark"] }) {
  const landmarkRef = useLandmark(landmark);
  return (
    <div ref={landmarkRef} data-slot-area-empty="" className="min-h-0 flex-1">
      <TerminalEmptyState />
    </div>
  );
}
