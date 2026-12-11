// SPDX-License-Identifier: MIT
/**
 * What the address field's text means: a web address to load, or words to search for (B5). An
 * address without a scheme gets `https://`; `localhost` and an IP keep `http://`. Anything else
 * searches. The search engine is a fixed default until Settings lets the person pick one.
 */

/** The search a non-address goes to. */
export const SEARCH_URL = "https://duckduckgo.com/?q=";

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** A host with a dot and a top-level part of letters, optionally a port and a path. */
const HOST_LIKE = /^[^\s/?#]+\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i;
const LOCAL = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?([/?#]\S*)?$/i;

/** The URL to load for what the person typed, or null for nothing typed. */
export function addressToUrl(text: string): string | null {
  const typed = text.trim();
  if (!typed) return null;
  if (/^(https?|file|about|data):/i.test(typed)) return typed;
  if (!/\s/.test(typed)) {
    if (LOCAL.test(typed)) return `http://${typed}`;
    if (HOST_LIKE.test(typed) && !SCHEME.test(typed.replace(/:\d+([/?#].*)?$/, ""))) {
      return `https://${typed}`;
    }
  }
  return SEARCH_URL + encodeURIComponent(typed);
}

/** How the address row shows a URL: its host, and the rest dimmed. */
export function splitUrl(url: string): { host: string; rest: string; secure: boolean | null } {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { host: url, rest: "", secure: null };
    const rest = `${u.pathname === "/" ? "" : u.pathname}${u.search}${u.hash}`;
    return { host: u.host, rest, secure: u.protocol === "https:" };
  } catch {
    return { host: url, rest: "", secure: null };
  }
}

/** A page's name on its tab: its title, else its host, else "New tab". */
export function pageTabName(page: { url: string; title: string } | undefined): string {
  if (!page) return "New tab";
  const title = page.title.trim();
  // The engine reports the URL as the title until the page names itself.
  if (title && title !== page.url) return title;
  const { host } = splitUrl(page.url);
  return page.url && page.url !== "about:blank" ? host : "New tab";
}
