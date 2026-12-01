// SPDX-License-Identifier: MIT
/**
 * The host's needs-you set, as the surfaces that show it read it: one subscription to the
 * `needsYou` topic for a place, so a count or chip shows exactly the set's items and never says
 * its own predicate.
 */
import { useEffect, useMemo, useState } from "react";

import { liveHub } from "@/features/dashboard/lib/live-hub";
import { parseTeamKey } from "@/shared/lib/team-key";

import type { NeedsYouRow } from "../lib/workspace-header-model";

/** The topic's place for one team's view, or null for a key that names no team. */
export function teamPlace(teamKey: string): string | null {
  const { orgSlug, teamName } = parseTeamKey(teamKey);
  return teamName ? `team:${orgSlug}/${teamName}` : null;
}

/** The set's items at `place` ("all" or "team:‹org›/‹team›"), or null until the set is read. */
export function useWaitingItems(place: string | null): readonly NeedsYouRow[] | null {
  const [items, setItems] = useState<{ place: string; rows: NeedsYouRow[] }>();
  useEffect(() => {
    if (!place) return;
    return liveHub.watch("needsYou", place, (snapshot) =>
      setItems({ place, rows: snapshot.snapshot as unknown as NeedsYouRow[] }),
    );
  }, [place]);
  return items && items.place === place ? items.rows : null;
}

/** The sessions the set's items at `place` are about (session ids or handles). */
export function useWaitingSessions(place: string | null): ReadonlySet<string> {
  const items = useWaitingItems(place);
  return useMemo(() => new Set((items ?? []).map((item) => item.session)), [items]);
}
