// SPDX-License-Identifier: MIT
/**
 * What's left of the Agents pane's row popover now that the quick view's shared frame hosts the
 * agent's chat and CLI: finding a row still in view, for focus to go back to when the row the
 * view opened from has scrolled away.
 */

/** The first row still in view in the list, to take focus when the popup's row scrolls away (or
 *  closes with its row no longer drawn). */
export function rowInView(scroller: Element): HTMLElement | null {
  const box = scroller.getBoundingClientRect();
  for (const row of Array.from(scroller.querySelectorAll(".ag-row"))) {
    const r = row.getBoundingClientRect();
    if (r.bottom <= box.top || r.top >= box.bottom) continue;
    const target = row.querySelector<HTMLElement>("button, [tabindex]:not([tabindex='-1'])");
    if (target) return target;
  }
  return null;
}
