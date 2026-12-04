// SPDX-License-Identifier: MIT
/**
 * The one CLI's host element, drawn once by the global CLI in the shell's workbench. Every "is
 * focus in the CLI" check and every scan for the CLI's terminals is scoped to it, so a terminal
 * drawn elsewhere (the Agents pane's quick view, a run's output) is never taken for a tile's.
 */
export const CLI_HOST_SELECTOR = "[data-xterm-host]";

/** Marks a slot area's tiles (its tile host and its tile bodies) with the area's id. A tile's
 *  terminals draw there, outside the CLI's host. */
export const TILE_AREA_ATTR = "data-tile-area";

/** The CLI's terminal area: its host, and every slot area's tiles. */
export const TERMINAL_AREA_SELECTOR = `${CLI_HOST_SELECTOR}, [${TILE_AREA_ATTR}]`;

/** Where to look for the CLI's terminals: its host, or null before it has mounted. */
export function cliHostRoot(): ParentNode | null {
  return document.querySelector(CLI_HOST_SELECTOR);
}

/** Whether `el` is in the CLI's terminal area: anywhere in its host, or in a slot area's tile
 *  that shows terminals (a workspace's, a shell's, an agent's). A file or page tile beside them
 *  keeps its own keys. */
export function inTerminalArea(el: Element | null | undefined): boolean {
  if (!el?.closest(TERMINAL_AREA_SELECTOR)) return false;
  if (el.closest(CLI_HOST_SELECTOR)) return true;
  return el.closest("[data-tile-frame]")?.querySelector("[data-terminal-session-id]") != null;
}
