// SPDX-License-Identifier: MIT
/**
 * The pinned edge's test world: the 14:02 sample day's org and teams in the org store, the
 * window's pins and the Inbox count over a fake backend, and the edge's store reset.
 */
import { vi } from "vitest";

import { SAMPLE_DAY } from "@/app/mock/sample-day";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

export const ORG = "acme";
export const INBOX = `inbox:${ORG}`;
export const NOTES = "notes:scratch";

/** The window's pins as the store keeps them, and each write the edge makes. */
export const backend = {
  pins: null as string[] | null,
  writes: [] as string[][],
  refuse: null as null | "fourth" | "flag-off" | "no-org",
  flag: true,
};

/** Unread needs-you mail to the person on the 14:02 day, by team. */
export function waitingOn(team: { org: string; team: string }): { count: number } {
  return {
    count: SAMPLE_DAY.inbox.filter(
      (card) =>
        card.org === team.org &&
        card.team === team.team &&
        card.to === "human" &&
        card.kind === "needs-you" &&
        !card.read,
    ).length,
  };
}

export const commandsMock = {
  windowPinsRead: vi.fn(async () => backend.pins ?? []),
  windowPinsWrite: vi.fn(async (keys: string[]) => {
    if (backend.refuse) return { refused: backend.refuse };
    backend.writes.push(keys);
    backend.pins = keys;
    return { ok: true as const };
  }),
  agentReadNeedsYouCount: vi.fn(async (team: { org: string; team: string }) => waitingOn(team)),
};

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
