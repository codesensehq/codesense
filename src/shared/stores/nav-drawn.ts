// SPDX-License-Identifier: MIT
/**
 * The team's nav as drawn: collapsed only when the person collapsed it (`navCollapsed`). Nothing
 * else folds the nav, the tiles' width floor included, so every reader of its drawn state reads
 * this.
 */
export const navDrawnCollapsed = (
  s: { readonly navCollapsed: Readonly<Record<string, boolean>> },
  teamKey: string,
): boolean => s.navCollapsed[teamKey] ?? false;
