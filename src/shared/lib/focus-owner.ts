// SPDX-License-Identifier: MIT
/** The attributes the focus indicator reads from the focused element up: the tile and the pane
 *  focus is in. */
const FOCUS_OWNER_ATTRS = ["data-focus-tile", "data-focus-pane"] as const;

/** Gives `to`, a surface drawn from the body, the tile and pane `from` sits in, so focus in the
 *  surface counts as in them, as it did when the surface was drawn where it opened. */
export function carryFocusOwner(from: Element | null, to: HTMLElement | null): void {
  if (!to) return;
  for (const attr of FOCUS_OWNER_ATTRS) {
    const value = from?.closest(`[${attr}]`)?.getAttribute(attr) ?? null;
    if (value === null) to.removeAttribute(attr);
    else to.setAttribute(attr, value);
  }
}
