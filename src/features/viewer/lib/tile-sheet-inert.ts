// SPDX-License-Identifier: MIT
/**
 * Makes the tiles inert while a sheet is open over them: no focus, no pointer input, out of the
 * accessibility tree. Set on the element directly rather than through a render, so the tiles are
 * live again the moment the sheet closes, before it hands focus back. Going inert drops focus
 * from a tile, so the sheet would hand it back to the page: once the sheet has closed, focus
 * left nowhere returns to where it was in the tiles.
 */
import { onSheetsChange, sheetsOpen } from "@/shared/lib/open-sheets";

/** Keeps `host` inert while a sheet is open, until the returned stop is called. */
export function inertUnderSheets(host: HTMLElement): () => void {
  let returnTo: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const apply = () => {
    const inert = sheetsOpen();
    if (inert === host.hasAttribute("inert")) return;
    if (inert) {
      clearTimeout(timer);
      const active = document.activeElement;
      returnTo = active instanceof HTMLElement && host.contains(active) ? active : null;
      host.toggleAttribute("inert", true);
      return;
    }
    host.removeAttribute("inert");
    const back = returnTo;
    returnTo = null;
    if (!back) return;
    // After the sheet has unmounted and handed focus back where it could.
    timer = setTimeout(() => {
      const active = document.activeElement;
      if ((!active || active === document.body) && back.isConnected) back.focus();
    });
  };
  apply();
  const stop = onSheetsChange(apply);
  return () => {
    stop();
    clearTimeout(timer);
    host.removeAttribute("inert");
  };
}
