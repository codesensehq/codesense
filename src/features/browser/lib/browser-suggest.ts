// SPDX-License-Identifier: MIT
/**
 * The address bar's suggestions (B19): up to 3 bookmarks, then up to 5 history entries, then
 * "Search for …". Each matches the typed words in its title or its URL, and carries the ranges
 * that matched so the row can bold them. History ranks by how recent and how often; a page that is
 * already a suggested bookmark isn't repeated.
 */

/** A page the bar can suggest. */
export interface SuggestPage {
  url: string;
  title: string;
}

/** A history entry's ranking data. */
export interface SuggestVisit extends SuggestPage {
  visitCount: number;
  lastVisitedAt: number;
}

/** `[start, end)` character ranges of a text. */
export type Ranges = ReadonlyArray<readonly [number, number]>;

export type Suggestion =
  | {
      kind: "bookmark" | "history";
      url: string;
      title: string;
      titleRanges: Ranges;
      urlRanges: Ranges;
    }
  | { kind: "search"; text: string };

const MAX_BOOKMARKS = 3;
const MAX_HISTORY = 5;
const DAY_MS = 86_400_000;

/** The typed words, lower-cased. */
function wordsOf(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Every range of `text` that a word matches, merged; null when some word matches nowhere in
 *  `texts` (all words must match the page, in its title or its URL). */
export function matchRanges(text: string, words: readonly string[]): Ranges {
  const lower = text.toLowerCase();
  const found: [number, number][] = [];
  for (const word of words) {
    let at = lower.indexOf(word);
    while (at >= 0) {
      found.push([at, at + word.length]);
      at = lower.indexOf(word, at + word.length);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of found) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

/** The URL as matched and shown: without its scheme and a leading `www.`. */
export function shownUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
}

function matchPage(page: SuggestPage, words: readonly string[]) {
  const url = shownUrl(page.url);
  const all = `${page.title}\n${url}`.toLowerCase();
  if (!words.every((w) => all.includes(w))) return null;
  return { titleRanges: matchRanges(page.title, words), urlRanges: matchRanges(url, words) };
}

/** History's rank: more visits and more recent rank higher; a visit's weight halves each week. */
export function visitScore(visit: SuggestVisit, now: number): number {
  const ageDays = Math.max(0, (now - visit.lastVisitedAt) / DAY_MS);
  return Math.log2(1 + visit.visitCount) * 0.5 ** (ageDays / 7);
}

/** The suggestions for what the person typed. */
export function suggest(
  query: string,
  bookmarks: readonly SuggestPage[],
  history: readonly SuggestVisit[],
  now: number = Date.now(),
): Suggestion[] {
  const text = query.trim();
  if (!text) return [];
  const words = wordsOf(text);
  const out: Suggestion[] = [];
  const shown = new Set<string>();
  for (const b of bookmarks) {
    if (out.length >= MAX_BOOKMARKS) break;
    const m = matchPage(b, words);
    if (!m || shown.has(b.url)) continue;
    shown.add(b.url);
    out.push({ kind: "bookmark", url: b.url, title: b.title, ...m });
  }
  const ranked = history
    .map((v) => ({ v, m: shown.has(v.url) ? null : matchPage(v, words) }))
    .filter((x): x is { v: SuggestVisit; m: NonNullable<ReturnType<typeof matchPage>> } => !!x.m)
    .sort((a, b) => visitScore(b.v, now) - visitScore(a.v, now))
    .slice(0, MAX_HISTORY);
  for (const { v, m } of ranked) out.push({ kind: "history", url: v.url, title: v.title, ...m });
  out.push({ kind: "search", text });
  return out;
}
