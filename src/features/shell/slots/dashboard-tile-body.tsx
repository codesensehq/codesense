// SPDX-License-Identifier: MIT
/**
 * A dashboard as a tile's body: today's slot host, framed under the `right-pane` slot with its
 * grants, CSP, theme and bridge unchanged, for the tile's page team rather than the team on
 * screen. A dashboard is always its ref's org's; a built-in or private one, whose ref names no
 * team, keeps the team it first mounted on (`firstTeamIn`). The tile host mounts it once per tile
 * key; it is never mounted with the tiles flag off, so the right pane keeps serving `right-pane`
 * as today.
 *
 * Its panel id is the tile's own, so the right pane's panel sweep, reveal and focus never take it
 * for one of theirs.
 */
import { useCallback, useEffect, useState } from "react";

import { dashboardRefOfKey } from "@/features/dashboard/lib/dashboard-ref";
import {
  dashboardPageTeam,
  resolveDashboardTileEntry,
} from "@/features/dashboard/lib/dashboard-tile";
import { Button } from "@/components/ui/button";
import { buildTeamKey } from "@/shared/lib/team-key";
import { defaultTeamForOrg, resolveRestoredTeam, useOrgStore } from "@/shared/stores/org-store";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import {
  listPanes,
  type DashboardRef,
  type FrameTeam,
  type PaneEntry,
  type PaneListing,
} from "@/tauri/commands";

import { LoadingWithReload } from "../components/loading-with-reload";
import type { TilePlace } from "../components/tile-body-kinds";
import { paneListingCache, usePaneStore } from "../right-pane/panes/pane-store";
import { inboxOfListing } from "./reveal-slot";
import { SlotDashboardHost } from "./slot-dashboard-host";

const INBOX_KEY = /^inbox:(.+)$/;

/** The panel id a dashboard tile's frame registers under. */
const dashboardTilePanelId = (tileKey: string) => `tile:${tileKey}`;

/** The team's pane listing: the warm cache or the hub's current one, else read once. `failed`
 *  after a read that failed, until `retry` reads again. */
function useTeamListing(teamKey: string | null, org: string | null, team: string | null) {
  const cached = paneListingCache.useValue(teamKey ?? "")?.listing;
  const current = usePaneStore((s) => (teamKey && s.teamKey === teamKey ? s.listing : null));
  const [read, setRead] = useState<{ teamKey: string; listing: PaneListing | null }>();
  const [attempt, setAttempt] = useState(0);
  const known = cached ?? current;
  useEffect(() => {
    if (known || !teamKey || !org || !team) return;
    let live = true;
    void listPanes(org, team)
      .then((listing) => live && setRead({ teamKey, listing }))
      .catch(() => live && setRead({ teamKey, listing: null }));
    return () => {
      live = false;
    };
  }, [known, teamKey, org, team, attempt]);
  const mine = read?.teamKey === teamKey ? read : undefined;
  const retry = useCallback(() => {
    setRead(undefined);
    setAttempt((n) => n + 1);
  }, []);
  return {
    listing: known ?? (mine?.listing ? mine.listing : undefined),
    failed: !known && !!mine && !mine.listing,
    retry,
  };
}

/** The team a dashboard whose ref names none shows for: the team on screen when it first
 *  mounted, if that team is in its org; else the team its org last showed, else its default.
 *  Read once, so no team switch moves it. */
function firstTeamIn(org: string, place: TilePlace | undefined): string | null {
  if (place?.team?.org === org) return place.team.team;
  const { orgs, lastTeamByOrgSlug, shownTeamsByOrgSlug } = useOrgStore.getState();
  const found = orgs.find((o) => o.slug === org);
  if (!found) return null;
  return (
    resolveRestoredTeam(found, lastTeamByOrgSlug, shownTeamsByOrgSlug) ??
    defaultTeamForOrg(found, shownTeamsByOrgSlug)
  );
}

const STATUS_NOTE =
  "flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground";

export function DashboardTileBody({
  tileKey,
  context,
  place,
  storyTeam,
  dashboard,
  pick = resolveDashboardTileEntry,
}: {
  tileKey: string;
  context: TileBodyContext;
  /** The org root and team on screen when the body first mounted. */
  place?: TilePlace;
  /** The team of the story workspace the tile sits in. */
  storyTeam?: FrameTeam | null;
  /** The dashboard, for a tile whose key does not name one. Default the key's. */
  dashboard?: DashboardRef;
  /** The listed pane that shows it. Default the ref's own, or what replaces a built-in. */
  pick?: (listing: PaneListing, ref: DashboardRef) => PaneEntry | undefined;
}) {
  const ref = dashboard ?? dashboardRefOfKey(tileKey);
  const pageTeam = ref ? dashboardPageTeam(ref, { storyTeam }) : null;
  const [firstTeam] = useState(() => (ref && !pageTeam ? firstTeamIn(ref.org, place) : null));
  const org = pageTeam?.org ?? ref?.org ?? null;
  const team = pageTeam?.team ?? firstTeam;
  const teamKey = org && team ? buildTeamKey(org, team) : null;
  const { listing, failed, retry } = useTeamListing(teamKey, org, team);
  const entry = ref && listing ? pick(listing, ref) : undefined;

  const panelId = dashboardTilePanelId(tileKey);
  const intent = usePaneStore((s) => s.pendingIntents[panelId]);
  const onIntentDelivered = useCallback(() => {
    if (intent) usePaneStore.getState().clearIntent(panelId, intent);
  }, [panelId, intent]);

  const { reportLoading } = context;
  const waiting = !!ref && !!teamKey && !failed && listing === undefined;
  useEffect(() => reportLoading(waiting), [waiting, reportLoading]);

  if (!ref || !teamKey)
    return (
      <div role="status" className={STATUS_NOTE}>
        {ref ? `No team of ${ref.org} to show this dashboard for.` : "This isn't a dashboard."}
      </div>
    );
  if (failed)
    return (
      <div role="alert" className={`${STATUS_NOTE} flex-col gap-2`}>
        Couldn't read {team}'s dashboards.
        <Button variant="outline" size="sm" onClick={retry}>
          Retry
        </Button>
      </div>
    );
  if (listing === undefined) return <LoadingWithReload quiet onReload={retry} />;
  if (!entry)
    return (
      <div role="status" className={STATUS_NOTE}>
        This dashboard isn't listed for {team}.
      </div>
    );
  return (
    <SlotDashboardHost
      slotId="right-pane"
      panelId={panelId}
      entry={entry}
      contentRoot={listing.contentRoot}
      teamKey={teamKey}
      keepTeam
      visible={context.visible}
      intent={intent}
      onIntentDelivered={onIntentDelivered}
      headerless
    />
  );
}

/** The org's Inbox as a tile's body: the inbox dashboard its team resolves, as the right pane's
 *  Inbox does, framed as a dashboard tile. Its team is the one it first mounted on, in its org. */
export function InboxTileBody({
  tileKey,
  context,
  place,
}: {
  tileKey: string;
  context: TileBodyContext;
  place?: TilePlace;
}) {
  const org = INBOX_KEY.exec(tileKey)?.[1];
  if (!org) return null;
  return (
    <DashboardTileBody
      tileKey={tileKey}
      context={context}
      place={place}
      dashboard={{ scope: "built-in", org, id: "inbox" }}
      pick={(listing) => inboxOfListing(org, listing.panes)}
    />
  );
}
