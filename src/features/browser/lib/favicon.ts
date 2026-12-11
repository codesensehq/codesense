// SPDX-License-Identifier: MIT
/**
 * Favicons for the Browser's UI: one data URL per host, kept by the engine beside the profile
 * (`src-tauri/src/browser/favicon.rs`). A host's icon is asked for once (`browser_favicon`) and then
 * arrives with `browser:favicon` whenever a page names it. The webview never fetches an icon itself.
 * `useFavicon` is null until an icon is known, so a row keeps its placeholder until then.
 */
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { create } from "zustand";

import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { listenScoped } from "@/shared/windows/listen-scoped";

export const FAVICON_EVENT = "browser:favicon";

interface FaviconState {
  /** A host's data URL, null when asked and none is kept; absent until asked. */
  icons: Readonly<Record<string, string | null>>;
}

export const useFavicons = create<FaviconState>(() => ({ icons: {} }));

/** The host of an http(s) URL, lowercased; null for anything else. */
export function faviconHostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

let listening: Promise<() => void> | null = null;
/** The hosts asked for once (`browser_favicon`); a clear forgets them. */
const asked = new Set<string>();

/** Starts this window's one listener for new icons; later calls do nothing. */
function listenToFavicons(): void {
  if (listening) return;
  listening = listenScoped<{ host: string; dataUrl: string } | { cleared: true }>(
    FAVICON_EVENT,
    "every-window",
    (event) => {
      const payload = event.payload;
      // Clear browsing data: every icon this window holds goes, and a host is asked again.
      if ("cleared" in payload) {
        asked.clear();
        useFavicons.setState({ icons: {} });
        return;
      }
      useFavicons.setState((s) => ({ icons: { ...s.icons, [payload.host]: payload.dataUrl } }));
    },
  );
}

/** Stops the listener (tests). */
export function stopFavicons(): void {
  listening?.then(safeUnlisten).catch(() => {});
  listening = null;
}

/** A host's favicon as a data URL, or null until one is known. */
export function useFavicon(host: string | null): string | null {
  const icon = useFavicons((s) => (host ? (s.icons[host] ?? null) : null));
  useEffect(() => {
    listenToFavicons();
    if (!host || asked.has(host)) return;
    asked.add(host);
    invoke<string | null>("browser_favicon", { host })
      .then((dataUrl) =>
        useFavicons.setState((s) =>
          s.icons[host] ? s : { icons: { ...s.icons, [host]: dataUrl ?? null } },
        ),
      )
      .catch(() => {});
  }, [host]);
  return icon;
}
