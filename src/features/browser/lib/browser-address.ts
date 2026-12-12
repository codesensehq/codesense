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

/** Addresses that are no web page (files, data, scripts, the engine's and the app's own pages):
 *  the engine refuses them, so here they do nothing rather than become a search. */
const NOT_WEB = /^(file|data|javascript|tauri|chrome|blob|view-source|about):(?!blank$)/i;

/** The URL to load for what the person typed, or null for nothing typed or an address no Browser
 *  tab opens (only web pages do; the engine refuses the rest too, so here they don't become a
 *  search). */
export function addressToUrl(text: string): string | null {
  const typed = text.trim();
  if (!typed || NOT_WEB.test(typed)) return null;
  if (/^https?:/i.test(typed)) return parses(typed) ? typed : null;
  if (/^about:blank$/i.test(typed)) return typed;
  if (!/\s/.test(typed)) {
    if (LOCAL.test(typed)) return `http://${typed}`;
    if (HOST_LIKE.test(typed) && !SCHEME.test(typed.replace(/:\d+([/?#].*)?$/, ""))) {
      return `https://${typed}`;
    }
  }
  return SEARCH_URL + encodeURIComponent(typed);
}

/** Why the Browser won't open what the person typed, or null when it will (or nothing was
 *  typed): said in the tile, since a refused address otherwise does nothing. */
export function refusedText(text: string): string | null {
  const typed = text.trim();
  const scheme = NOT_WEB.exec(typed)?.[1];
  if (scheme) return `The Browser won't open ${scheme.toLowerCase()}: addresses.`;
  if (/^https?:/i.test(typed) && !parses(typed))
    return "That isn't a web address the Browser can open.";
  return null;
}

const parses = (url: string) => {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
};

/** How the address row shows a URL: its host, and the rest dimmed. */
export function splitUrl(url: string): { host: string; rest: string; secure: boolean | null } {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:")
      return { host: url, rest: "", secure: null };
    const rest = `${u.pathname === "/" ? "" : u.pathname}${u.search}${u.hash}`;
    return { host: u.host, rest, secure: u.protocol === "https:" };
  } catch {
    return { host: url, rest: "", secure: null };
  }
}

/** A loading page held by the Keychain, as its tab says it. */
export const KEYCHAIN_WAIT = "Waiting for Keychain access…";
/** Why, on the tab's tooltip: the prompt is easy to miss. */
export const KEYCHAIN_HINT = "macOS may be showing a prompt behind other windows.";

/** Whether a page is loading but held until macOS Keychain access is answered. */
export const waitsForKeychain = (
  page: { loading?: boolean; waitingForKeychain?: boolean } | undefined,
) => !!page?.loading && !!page.waitingForKeychain;

/** A page's name on its tab: its title, else its host, else "New tab"; while the Keychain holds
 *  it, that wait. */
export function pageTabName(
  page: { url: string; title: string; loading?: boolean; waitingForKeychain?: boolean } | undefined,
): string {
  if (!page) return "New tab";
  if (waitsForKeychain(page)) return KEYCHAIN_WAIT;
  const title = page.title.trim();
  // The engine reports the URL as the title until the page names itself.
  if (title && title !== page.url) return title;
  const { host } = splitUrl(page.url);
  return page.url && page.url !== "about:blank" ? host : "New tab";
}

/** What the stage says while the engine starts: the site the tab opens, so a restored tab reads as
 *  opening its page rather than waiting on the engine. */
export function openingText(address: string | null): string {
  const host = address ? splitUrl(address).host : "";
  return host ? `Opening ${host}…` : "Starting the browser…";
}
