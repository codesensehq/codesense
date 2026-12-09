// SPDX-License-Identifier: MIT
/**
 * Esc restores an expanded tile group only from a tab bar or a group header, never from inside
 * a tile body, where Esc stays the body's.
 */
export function isExpandEscapeTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && !!target.closest('[data-tile-group-header], [role="tablist"]')
  );
}
