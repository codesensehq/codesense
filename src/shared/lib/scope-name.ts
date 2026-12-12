// SPDX-License-Identifier: MIT
/**
 * What the user calls the scope they work in: the open context repo, by its name. Teams stay in
 * storage and in every `teamKey` (one per context repo), but the UI never names a team or offers
 * a team choice: wherever a team was named, its context repo is.
 */
import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

import { parseTeamKey } from "./parse-team-key";

/** The name of the context repo `teamKey` (or an org slug) is in: its display name, else its
 *  slug. */
export function scopeNameOf(
  teamKey: string,
  orgs: readonly Pick<Org, "slug" | "display_name">[] = useOrgStore.getState().orgs,
): string {
  const { orgSlug } = parseTeamKey(teamKey);
  return orgs.find((o) => o.slug === orgSlug)?.display_name?.trim() || orgSlug;
}

/** {@link scopeNameOf}, read again as the context repos change; null for null. */
export function useScopeName(teamKey: string | null): string | null {
  const orgs = useOrgStore((s) => s.orgs);
  return teamKey === null ? null : scopeNameOf(teamKey, orgs);
}
