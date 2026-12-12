// SPDX-License-Identifier: MIT
/**
 * Where on screen an agent's presence goes, from the tile it last acted in: an app or HTML tile's
 * frame id, or a host tile's key. Looked up in the person's own view only (never a hidden team's
 * copy), and never changing it: a tile they can see draws the marks in its frame; a tile in a
 * background tab puts the agent's face on that tab's pill; a tile not on screen draws nothing
 * here (the roster carries it).
 *
 * Each tab's body draws its own frame (`[data-tile-body] [data-tile-frame]`), and the step rects
 * are relative to that frame; only the shown body's frame, and the pills in its bar, are seen.
 */
import { queryAllShown, queryShown } from "@/shared/lib/warm-scopes/hidden-team";

export type PresencePlace =
  /** The tile is shown: marks go in its frame, whose box the step rects are relative to. */
  | { kind: "tile"; frame: HTMLElement }
  /** The tile is a background tab: the face goes on its pill. */
  | { kind: "pill"; pill: HTMLElement }
  | null;

/** The tile an agent acted in: its body, and the frame the step rects are relative to. */
function tileOf(tile: string, root: ParentNode): { body: HTMLElement; frame: HTMLElement } | null {
  const id = CSS.escape(tile);
  const iframe = queryShown<HTMLIFrameElement>(`iframe[data-cs-frame-id="${id}"]`, root);
  const body = iframe
    ? iframe.closest<HTMLElement>("[data-tile-body]")
    : queryShown<HTMLElement>(`[data-tile-body="${id}"]`, root);
  const frame = iframe
    ? iframe.closest<HTMLElement>("[data-tile-frame]")
    : (body?.querySelector<HTMLElement>("[data-tile-frame]") ?? null);
  // A Browser tab's step rects are its page's, below the tile's tab bar and address row.
  const page = tile.startsWith("browser:")
    ? body?.querySelector<HTMLElement>("[data-browser-stage]")
    : null;
  return body && frame ? { body, frame: page ?? frame } : null;
}

/** `key`'s pill where the person sees it: in the shown tab's bar, never a hidden body's. */
export function pillOf(key: string, root: ParentNode = document): HTMLElement | null {
  const pills = queryAllShown<HTMLElement>(`[data-tile-tab="${CSS.escape(key)}"]`, root);
  return pills.find((p) => !p.closest('[data-tile-body][data-tile-shown="false"]')) ?? null;
}

/** Where `tile`'s presence goes now. */
export function placeOf(tile: string | null, root: ParentNode = document): PresencePlace {
  if (!tile) return null;
  const found = tileOf(tile, root);
  // A tab never shown yet has no body; a host tile's key still names its pill.
  if (!found) {
    const pill = pillOf(tile, root);
    return pill ? { kind: "pill", pill } : null;
  }
  if (found.body.dataset.tileShown === "true") return { kind: "tile", frame: found.frame };
  const key = found.body.dataset.tileBody;
  const pill = key ? pillOf(key, root) : null;
  return pill ? { kind: "pill", pill } : null;
}
