// SPDX-License-Identifier: MIT
/**
 * Clear browsing data, All time: cookies and site data (signs you out of sites), cached images and
 * files, and history. The engine clears what it can at once and the rest at its next start; the
 * site storage it clears at once is that of every origin the history or an open tab knows, so it
 * is read before history goes. Open Browser tabs reload afterwards. Bookmarks are never touched.
 */
import { logger } from "@/shared/lib/logger";
import { useOrgStore } from "@/shared/stores/org-store";

import { browserClearData, browserGo } from "./browser-commands";
import { forgetHistory } from "./browser-library";
import { useBrowserPages } from "./browser-pages";
import { listHistory } from "./browser-records";

export interface ClearChoice {
  cookies: boolean;
  cache: boolean;
  history: boolean;
}

/** The origins of `urls` (http and https only), once each. */
export function originsOf(urls: readonly string[]): string[] {
  const out = new Set<string>();
  for (const url of urls) {
    try {
      const u = new URL(url);
      if (u.protocol === "http:" || u.protocol === "https:") out.add(u.origin);
    } catch {
      // Not a URL: nothing to clear for it.
    }
  }
  return [...out];
}

export async function clearBrowsingData(choice: ClearChoice): Promise<void> {
  const org = useOrgStore.getState().activeOrgSlug ?? null;
  const pages = useBrowserPages.getState().pages;
  const history = org ? await listHistory(org).catch(() => []) : [];
  const origins = originsOf([
    ...history.map((h) => h.url),
    ...Object.values(pages).map((p) => p.url),
  ]);
  if (choice.cookies || choice.cache) await browserClearData(choice.cookies, choice.cache, origins);
  if (choice.history && history.length > 0) await forgetHistory(history.map((h) => h.id));
  // The open tabs show the cleared state (signed out of sites) at once.
  if (choice.cookies) {
    for (const key of Object.keys(pages)) {
      browserGo(key, "reload").catch((e) => logger.warn("browser", `Reload failed: ${String(e)}`));
    }
  }
}
