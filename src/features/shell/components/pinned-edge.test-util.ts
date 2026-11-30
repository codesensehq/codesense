// SPDX-License-Identifier: MIT
/**
 * The pinned edge's test world: the 14:02 sample day's org and teams in the org store, the
 * window's pins and the Inbox count over a fake backend, and the edge's store reset.
 */
import { SAMPLE_DAY } from "@/app/mock/sample-day";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

import { backend, commandsMock, ORG } from "./pinned-edge.test-backend";

export { backend, commandsMock, INBOX, NOTES, ORG, waitingOn } from "./pinned-edge.test-backend";

/** The org store holding the sample day's org and its teams, active. */
export function seedOrg() {
  const teams = SAMPLE_DAY.teams.filter((t) => t.org === ORG).map((t) => ({ name: t.team }));
  useOrgStore.setState({
    orgs: [{ slug: ORG, display_name: "Acme", org_root: "/orgs/acme", teams } as unknown as Org],
    activeOrgSlug: ORG,
  });
}

export function resetWorld() {
  backend.pins = null;
  backend.writes = [];
  backend.refuse = null;
  backend.flag = true;
  localStorage.clear();
  usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
  for (const fn of Object.values(commandsMock)) fn.mockClear();
  seedOrg();
}
