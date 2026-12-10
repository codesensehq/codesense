// SPDX-License-Identifier: MIT
/**
 * The presence roster for this window, fed from the launch tree, the presence stream, each
 * session's progress and the group it set. Locations are read from the stores as the roster is
 * built; a click resolves the session's place again, at the click.
 *
 * `presenceOn` says which agents have presence on; until per-agent presence lands, none do and
 * every agent is in the quiet count.
 */
import { useCallback, useMemo } from "react";

import { readPlaceInput, selectSessionPlace } from "@/features/agents-live/lib/session-place";
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import { projectedSession, useAgentListTrees } from "@/features/viewer/lib/agent-list-projection";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { SessionProgress } from "@/tauri/commands";

import { goToRosterEntry } from "../lib/presence-go-to";
import { locationOf, readTileHome } from "../lib/presence-location";
import type { AgentPresence } from "../lib/presence-model";
import { buildRoster, type Roster, type RosterEntry } from "../lib/presence-roster";
import { usePresenceStore } from "../lib/presence-store";

const NONE_ON = () => false;

/** The group an agent set itself with `work_group_set`, as its session row carries it. */
const workGroupOfNode = (node: AgentTreeNode): string | null =>
  node.row.workGroup?.trim() || null;

function locate(node: AgentTreeNode, presence: AgentPresence | null) {
  const place = selectSessionPlace(readPlaceInput(node.row, getActiveTeamKey(), null));
  return locationOf({ tile: presence?.tile ?? null, place, tileHome: readTileHome });
}

export function usePresenceRoster(presenceOn: (session: string) => boolean = NONE_ON): {
  roster: Roster;
  goTo: (entry: RosterEntry) => void;
} {
  const trees = useAgentListTrees();
  const presence = usePresenceStore((s) => s.bySession);
  const progress = useViewerStore((s) => s.progressBySession);
  const roster = useMemo(
    () =>
      buildRoster({
        trees,
        presence,
        progressOf: (session) => {
          const p = progress[session];
          return p ? ({ ...p, atMs: 0 } as SessionProgress) : null;
        },
        workGroupOf: workGroupOfNode,
        presenceOn,
        locate,
      }),
    [trees, presence, progress, presenceOn],
  );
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
