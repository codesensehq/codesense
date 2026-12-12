// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

/**
 * What the stylesheet at `path` (from the repo root) declares for `prop` on `el`: the last rule
 * that matches, its rules being written in the order they override (jsdom's computed style drops
 * `var()`). Set a theme class before rendering: jsdom caches selector matches and
 * misses a later class change on the root.
 */
export function declared(path: string, el: Element, prop: string): string | undefined {
  const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const name = prop.replace(/[-]/g, "\\-");
  let value: string | undefined;
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const at = body.match(new RegExp(`(?:^|;)\\s*${name}:\\s*([^;]+)`));
    if (at && el.matches(selector.trim())) value = at[1].trim();
  }
  return value;
}
