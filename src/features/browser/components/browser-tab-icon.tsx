// SPDX-License-Identifier: MIT
/** A Browser tab's icon: its page's favicon once known, else a globe. */
import { Globe } from "lucide-react";

import { useBrowserPages } from "../lib/browser-pages";
import { faviconHostOf, useFavicon } from "../lib/favicon";

export function BrowserTabIcon({ tileKey }: { tileKey: string }) {
  const url = useBrowserPages((s) => s.pages[tileKey]?.url ?? null);
  const icon = useFavicon(faviconHostOf(url));
  return icon ? (
    <img src={icon} alt="" aria-hidden width={12} height={12} className="shrink-0 rounded-[2px]" />
  ) : (
    <Globe size={12} aria-hidden className="opacity-70" />
  );
}
