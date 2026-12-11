// SPDX-License-Identifier: MIT
/**
 * The presence roster for this window, fed from the agents list's rows, the presence stream and
 * each session's progress. Locations are read from the stores as the roster is built; a click
 * resolves the session's place again, at the click.
 *
 * The roster is keyed by role. This window remembers the first session it saw for each role, so a
 * later session in the role shows as a fresh context on the same entry.
 *
 * `presenceOn` says which roles have presence on; until per-agent presence lands, none do and
 * every agent is in the quiet count.
 */
import { useCallback, useMemo } from "react";

import { readPlaceInput, selectSessionPlace } from "@/features/agents-live/lib/session-place";
import { flattenRows } from "@/features/viewer/lib/agent-list-view";
import { projectedSession, useAgentListTrees } from "@/features/viewer/lib/agent-list-projection";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow, SessionProgress } from "@/tauri/commands";

import { goToRosterEntry } from "../lib/presence-go-to";
import { locationOf, readTileHome } from "../lib/presence-location";
import type { AgentPresence } from "../lib/presence-model";
import { useWaitingBySession } from "@/features/weft/hooks/use-needs-you-set";
import { buildRoster, type Roster, type RosterEntry } from "../lib/presence-roster";
import { usePresenceStore } from "../lib/presence-store";

const NONE_ON = () => false;

/** The first session this window saw for each role. */
const firstSessions = new Map<string, string>();

function locate(row: AgentSessionRow, presence: AgentPresence | null) {
  const place = selectSessionPlace(readPlaceInput(row, getActiveTeamKey(), null));
  return locationOf({ tile: presence?.tile ?? null, place, tileHome: readTileHome });
}

type Node = Roster["groups"][number]["leads"][number];
function remember(node: Node) {
  if (!firstSessions.has(node.role.key)) firstSessions.set(node.role.key, node.currentSession);
  node.children.forEach(remember);
}

export function usePresenceRoster(presenceOn: (roleKey: string) => boolean = NONE_ON): {
  roster: Roster;
  goTo: (entry: RosterEntry) => void;
} {
  const trees = useAgentListTrees();
  // Read and kept read here: the roster shows who waits wherever it is, agent tiles open or not.
  const waiting = useWaitingBySession();
  const presence = usePresenceStore((s) => s.bySession);
  const progress = useViewerStore((s) => s.progressBySession);
  const roster = useMemo(() => {
    const built = buildRoster({
      // A row an other team's group also lists is one row.
      rows: [
        ...new Map(
          [...trees.values()].flatMap((nodes) => flattenRows(nodes)).map((r) => [r.handle, r]),
        ).values(),
      ],
      presence,
      progressOf: (session) => {
        const p = progress[session];
        return p ? ({ ...p, atMs: 0 } as SessionProgress) : null;
      },
      presenceOn,
      locate,
      waiting,
      firstSessionOf: (role) => firstSessions.get(role) ?? null,
    });
    built.groups.forEach((group) => group.leads.forEach(remember));
    return built;
  }, [trees, presence, progress, presenceOn, waiting]);
  const goTo = useCallback((entry: RosterEntry) => {
    goToRosterEntry(entry, (session) => {
      const row = projectedSession(session);
      return row
        ? selectSessionPlace(readPlaceInput(row, getActiveTeamKey(), null))
        : { kind: "no-tab" };
    });
  }, []);
  return { roster, goTo };
}
