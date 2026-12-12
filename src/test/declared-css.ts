// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

/**
 * What the stylesheet at `path` (from the repo root) declares for `prop` on `el`: the last rule
 * that matches, its rules being written in the order they override (jsdom's computed style drops
 * `var()`). Set a theme class before rendering: jsdom caches selector matches and
 * misses a later class change on the root.
 */
export function declared(
  path: string,
  el: Element,
  prop: string,
  /** Read `el`'s `::before` or `::after` instead of `el` itself. */
  pseudo?: "before" | "after",
): string | undefined {
  const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const name = prop.replace(/[-]/g, "\\-");
  // A rule's selectors that address `el` (or its pseudo-element), with the `::…` taken off.
  const ownSelectors = (list: string) =>
    list
      .split(",")
      .map((s) => s.trim())
      .flatMap((s) => {
        const at = s.indexOf("::");
        if (pseudo) return at >= 0 && s.slice(at + 2) === pseudo ? [s.slice(0, at)] : [];
        return at >= 0 ? [] : [s];
      });
  let value: string | undefined;
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const at = body.match(new RegExp(`(?:^|;)\\s*${name}:\\s*([^;]+)`));
    if (at && ownSelectors(selector).some((s) => el.matches(s))) value = at[1].trim();
  }
  return value;
}
