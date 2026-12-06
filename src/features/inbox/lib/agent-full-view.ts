// SPDX-License-Identifier: MIT
import { teamContentRoot } from "@/features/viewer/lib/team-landing-page";
import { openFileInTeam } from "@/shared/lib/open-file-in-team";
import { join } from "@/shared/lib/path";
import { teamContentPage } from "@/shared/lib/team-content-page";
import type { Org } from "@/shared/types/domain";

/** The page's route: it names the session in the fragment, which the viewer replays to the page. */
export const agentPageHash = (handle: string) => `#session=${encodeURIComponent(handle)}`;

/**
 * The absolute path of the agent page a team declares in `teams.yml` (`agent_page:`, relative to the
 * team's content), or `null` when it declares none or the org has no root. The app names no page of
 * its own: a team without the setting has no Full view.
 */
export function teamAgentPage(orgs: readonly Org[], org: string, team: string): string | null {
  const declared = teamContentPage(orgs, org, team, "agent_page");
  const orgRoot = orgs.find((o) => o.slug === org)?.org_root;
  return declared && orgRoot ? join(teamContentRoot(orgRoot, team), declared) : null;
}

/** Open the agent's page (`page`, its absolute path) for the session `handle`, as a pinned tab. */
export function openAgentFullView(
  { org, team, handle, page }: { org: string; team: string; handle: string; page: string },
  open: typeof openFileInTeam = openFileInTeam,
): void {
  open({ org, team, path: page }, { newTab: true, hash: agentPageHash(handle) });
}

/** The label an agent page goes by: its file name, spaced and capitalised. */
export function agentPageLabel(page: string): string {
  const name = (page.split("/").pop() ?? page).replace(/\.html?$/i, "").replace(/[-_]+/g, " ");
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : page;
}

/**
 * What a page shows in place of its frame: a hint when it is its team's agent page opened with no
 * session in its route (`#session=…`), else null, and the page loads as usual. Names the first
 * running agent of the team (`agents`, in launch order) the page can open for, or none.
 */
export function agentPageHint(args: {
  orgs: readonly Org[];
  team: { org: string; team: string } | null;
  filePath: string;
  hash: string | null | undefined;
  agents: readonly { handle: string }[];
}): { label: string; handle: string | null } | null {
  const { orgs, team, filePath, hash, agents } = args;
  if (!team || teamAgentPage(orgs, team.org, team.team) !== filePath) return null;
  const session = new URLSearchParams((hash ?? "").replace(/^#/, "")).get("session");
  if (session) return null;
  return { label: agentPageLabel(filePath), handle: agents[0]?.handle ?? null };
}
