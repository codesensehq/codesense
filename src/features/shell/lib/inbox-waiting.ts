// SPDX-License-Identifier: MIT
/**
 * How many Inbox items wait on the person: the sum of `agentReadNeedsYouCount` over the window's
 * teams (the active org's). The Inbox pin's badge and the title-bar Inbox count read this one
 * number, so they never disagree.
 */
import { useEffect, useMemo, useState } from "react";

import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { useOrgStore } from "@/shared/stores/org-store";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { agentReadNeedsYouCount, type InboxTeam } from "@/tauri/commands";
import { AGENT_INBOX_CHANGED_EVENT } from "@/tauri/events";

/** The Inbox items waiting on the person across `teams`. */
export async function readInboxWaiting(
  teams: readonly InboxTeam[],
  read: (team: InboxTeam) => Promise<{ count: number }> = agentReadNeedsYouCount,
): Promise<number> {
  const counts = await Promise.all(teams.map((team) => read(team).then((r) => r.count)));
  return counts.reduce((sum, n) => sum + n, 0);
}

/** The window's inbox teams: the active org's. The same list until a team is added, removed
 *  or renamed, so a read keyed on it reruns only then. */
export function useWindowTeams(): readonly InboxTeam[] {
  const key = useOrgStore((s) => {
    const org = s.orgs.find((o) => o.slug === s.activeOrgSlug);
    return org ? JSON.stringify(org.teams.map((t) => ({ org: org.slug, team: t.name }))) : "[]";
  });
  return useMemo(() => JSON.parse(key) as InboxTeam[], [key]);
}

/** The Inbox items waiting on the person across the window's teams, read again whenever an
 *  inbox changes; null until read, and while `enabled` is false (nothing is read then). */
export function useInboxWaiting(enabled: boolean): number | null {
  const teams = useWindowTeams();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const reread = () =>
      void readInboxWaiting(teams)
        .then((n) => live && setCount(n))
        .catch(() => {});
    reread();
    // No event bus (a plain browser, a test): the read still happens once.
    const sub = listenScoped(AGENT_INBOX_CHANGED_EVENT, "every-window", reread).catch(
      () => () => {},
    );
    return () => {
      live = false;
      void sub.then(safeUnlisten).catch(() => {});
    };
  }, [enabled, teams]);
  return enabled ? count : null;
}
