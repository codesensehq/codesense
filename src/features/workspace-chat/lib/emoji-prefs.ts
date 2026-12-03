// SPDX-License-Identifier: MIT
/**
 * The React composers' Recent emoji and skin tone, kept in the Inbox pane's own prefs entry
 * (`reactionRecents`, `skinTone`), so the pane and every composer share one Recent and one tone
 * and both survive a reload. The entry is the one of the Inbox pane the person sees for the
 * composer's team (the owning scope's, else the active team's): a team or private fork when the
 * listing and the profile's choice name one, else the built-in. With no team, or while the prefs
 * can't be read, Recent and tone live for this session only, as they did before.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { basename } from "@/shared/lib/path";
import { useDashboardProfileStore } from "@/features/dashboard/lib/dashboard-profile";
import {
  paneEntryPrefsKey,
  readDashboardPrefs,
  updateDashboardPrefs,
} from "@/features/dashboard/lib/dashboard-prefs";
import { dashboardRefKey } from "@/features/dashboard/lib/dashboard-ref";
import { usePrefsStore } from "@/features/dashboard/lib/prefs-store";
import { inboxOfListing } from "@/features/shell/slots/reveal-slot";
import { paneListingCache, usePaneStore } from "@/features/shell/right-pane/panes/pane-store";
import { buildTeamKey, NO_TEAM_SENTINEL, parseTeamKey } from "@/shared/lib/team-key";
import { useOwningScope } from "@/shared/lib/warm-scopes";
import { useOrgStore } from "@/shared/stores/org-store";
import type { DashboardRef, PaneEntry } from "@/tauri/commands";
import type {
  EmojiPick,
  EmojiRecent,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-picker.js";

/** Most Recent entries kept, and the longest glyph and name a stored one may have. */
export const RECENT_MAX = 16;
export const GLYPH_MAX = 16;
export const NAME_MAX = 64;

type Tuple = [string, string, EmojiRecent["toneable"]];

const validToneable = (t: unknown): t is 0 | 1 | string[] =>
  t === 0 ||
  t === 1 ||
  (Array.isArray(t) &&
    t.length === 5 &&
    t.every((v) => typeof v === "string" && v.length <= GLYPH_MAX));

/** The pane's stored form: `[glyph, name, toneable]`. */
export const toTuples = (recents: readonly EmojiRecent[]): Tuple[] =>
  recents.map((r) => [r.e, r.name, r.toneable ?? 0]);

/** Stored Recent as the picker takes it: well-formed tuples only, deduped, at most 16; anything
 *  else reads as `[]`. */
export function fromTuples(raw: unknown): EmojiRecent[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: EmojiRecent[] = [];
  for (const r of raw) {
    if (out.length >= RECENT_MAX) break;
    if (!Array.isArray(r)) continue;
    const [e, name, toneable] = r as unknown[];
    if (typeof e !== "string" || !e || e.length > GLYPH_MAX) continue;
    if (typeof name !== "string" || name.length > NAME_MAX || seen.has(e)) continue;
    seen.add(e);
    out.push({ e, name, toneable: validToneable(toneable) ? toneable : 0 });
  }
  return out;
}

/** A stored tone: an integer from 0 (none) to 5, else 0. */
export const validTone = (v: unknown): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 5 ? v : 0;

const remembered = (item: EmojiPick, list: readonly EmojiRecent[]) =>
  [item, ...list.filter((r) => r.e !== item.e)].slice(0, RECENT_MAX);

/** Where the prefs live: the entry's key, and the source a private install reads until it forks. */
export type EmojiPrefsTarget = { key: string; installedFrom?: DashboardRef };

/** The Inbox pane's entry for `teamKey`, given that team's pane listing (if known). */
export function emojiPrefsTarget(
  teamKey: string | null,
  panes: readonly PaneEntry[] | undefined,
): EmojiPrefsTarget | null {
  if (!teamKey || teamKey === NO_TEAM_SENTINEL) return null;
  const org = parseTeamKey(teamKey).orgSlug;
  if (!org) return null;
  const entry = panes ? inboxOfListing(org, panes) : undefined;
  if (!entry) return { key: `dashboard:built-in:${org}/inbox` };
  const key = paneEntryPrefsKey({
    dashboardRef: entry.dashboardRef,
    panesDir: entry.panesDir,
    fileName: basename(entry.path) || `${entry.id}.html`,
  });
  const installedFrom = entry.dashboardRef?.installedFrom;
  return installedFrom ? { key, installedFrom } : { key };
}

/** The target for the composer's team, following a listing or a profile choice that arrives (or
 *  changes) after mount. A pane-store listing counts only while it is this team's. */
function useEmojiPrefsTarget(): EmojiPrefsTarget | null {
  const owningScope = useOwningScope();
  const activeOrg = useOrgStore((s) => s.activeOrgSlug);
  const activeTeam = useOrgStore((s) => s.activeTeamName);
  const teamKey =
    owningScope ?? (activeOrg && activeTeam ? buildTeamKey(activeOrg, activeTeam) : null);
  const org = teamKey ? parseTeamKey(teamKey).orgSlug : null;
  // `inboxOfListing` reads the profile's choice imperatively; this re-runs it when that arrives.
  const profile = useDashboardProfileStore((s) =>
    !org ? null : s.org === org ? s.profile : s.warm[org],
  );
  const cached = paneListingCache.useValue(teamKey ?? "");
  const stored = usePaneStore((s) =>
    teamKey !== null && s.teamKey === teamKey ? s.listing : null,
  );
  const panes = (cached?.listing ?? stored)?.panes;
  const resolved = useMemo(
    () => JSON.stringify(emojiPrefsTarget(teamKey, panes)),
    // `profile` is read through `inboxOfListing`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teamKey, panes, profile],
  );
  // One object per target, so effects keyed on it don't re-run for an equal one.
  return useMemo(() => JSON.parse(resolved) as EmojiPrefsTarget | null, [resolved]);
}

type Held = { recents: EmojiRecent[]; tone: number; writes: number };
/** Every composer's Recent and tone, per entry key ("" for session-only memory). */
const held = new Map<string, Held>();
const heldFor = (key: string) => {
  let h = held.get(key);
  if (!h) held.set(key, (h = { recents: [], tone: 0, writes: 0 }));
  return h;
};
const take = (h: Held, data: Record<string, unknown>) => {
  h.recents = fromTuples(data.reactionRecents);
  h.tone = validTone(data.skinTone);
};

/** Forget what every composer holds (tests start each case with none). */
export function resetEmojiPrefs(): void {
  held.clear();
}

/** The picker's view of Recent and tone, and the two changes a composer makes. */
export type EmojiPrefs = {
  recents: () => EmojiRecent[];
  tone: () => number;
  remember: (item: EmojiPick) => void;
  setTone: (tone: number) => void;
};

/** Recent and tone for this composer, stable across renders: the picker reads them when it
 *  draws, so a key that resolves later, or a write from the pane, shows without a remount. */
export function useEmojiPrefs(): EmojiPrefs {
  const target = useEmojiPrefsTarget();
  const targetRef = useRef(target);
  useLayoutEffect(() => {
    targetRef.current = target;
  }, [target]);
  const key = target?.key ?? "";

  // The pane's entry from the live prefs store: a write from the pane (or another composer)
  // shows at once. Until the store is ready, or while it is parked, the mount's read fills in.
  const live = usePrefsStore((s) => {
    if (!target || !s.ownedReady || s.parked) return undefined;
    const all = s.owned.dashboardPrefs as Record<string, { data?: unknown }> | undefined;
    const entry =
      all?.[target.key] ??
      (target.installedFrom ? all?.[dashboardRefKey(target.installedFrom)] : undefined);
    return entry?.data;
  });
  useEffect(() => {
    if (live && typeof live === "object") take(heldFor(key), live as Record<string, unknown>);
  }, [key, live]);

  useEffect(() => {
    if (!target) return;
    const h = heldFor(target.key);
    const writes = h.writes;
    let gone = false;
    readDashboardPrefs(target.key, undefined, target.installedFrom)
      .then((data) => {
        // A pick made since the read began is newer than what it read.
        if (!gone && h.writes === writes) take(h, data);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [target]);

  return useMemo<EmojiPrefs>(() => {
    const current = () => heldFor(targetRef.current?.key ?? "");
    const write = (fn: (data: Record<string, unknown>) => Record<string, unknown>) => {
      const t = targetRef.current;
      if (!t) return;
      const h = heldFor(t.key);
      h.writes++;
      // Refused (`too-large`) or unreadable: the pick stays in memory for this session.
      updateDashboardPrefs(t.key, fn, undefined, t.installedFrom)
        .then((data) => take(h, data))
        .catch(() => {});
    };
    return {
      recents: () => current().recents,
      tone: () => current().tone,
      remember: (item) => {
        const h = current();
        h.recents = remembered(item, h.recents);
        write((data) => ({
          reactionRecents: toTuples(remembered(item, fromTuples(data.reactionRecents))),
        }));
      },
      setTone: (tone) => {
        current().tone = validTone(tone);
        write(() => ({ skinTone: validTone(tone) }));
      },
    };
  }, []);
}
