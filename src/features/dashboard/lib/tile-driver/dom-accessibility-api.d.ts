// SPDX-License-Identifier: MIT
// dom-accessibility-api 0.5 ships its types beside an `exports` map that does not name them, so
// bundler resolution cannot find them. These are the two functions the tile driver uses, as the
// package declares them.
declare module "dom-accessibility-api" {
  export function computeAccessibleName(
    root: Element,
    options?: {
      computedStyleSupportsPseudoElements?: boolean;
      getComputedStyle?: typeof window.getComputedStyle;
      hidden?: boolean;
    },
  ): string;
  export function getRole(element: Element): string | null;
}
