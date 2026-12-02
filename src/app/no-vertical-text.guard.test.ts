// SPDX-License-Identifier: MIT
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * No text in the app is drawn sideways: a name that does not fit is its tooltip, never a rotated
 * caption. This guard fails if any source under `src/` sets `writing-mode` to a vertical or
 * sideways value, in CSS, in a Tailwind arbitrary class, in an inline style or in a style write.
 * Turning an icon (`rotate-90`, `rotate(-90deg)`) turns a glyph, not text, and stays allowed.
 */

const REPO = resolve(__dirname, "../..");
const SELF = relative(REPO, __filename);
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const SOURCE = /\.(ts|tsx|css)$/;

/** `writing-mode: vertical-rl` in CSS, `[writing-mode:vertical-rl]` in a class, and
 *  `setProperty("writing-mode", "vertical-rl")`. */
const CSS_FORM = /writing-mode["'`]?\s*[:,]\s*["'`]?(vertical|sideways)-(rl|lr)\b/i;
/** `writingMode: "vertical-rl"` in an inline style, and `el.style.writingMode = "vertical-rl"`. */
const STYLE_FORM = /writingMode\s*[:=]\s*["'`](vertical|sideways)-(rl|lr)\b/i;

function verticalTextHits(text: string): number[] {
  const hits: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (CSS_FORM.test(line) || STYLE_FORM.test(line)) hits.push(i + 1);
  });
  return hits;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    // lstat: a symlink is never followed, so a dangling or cyclic link can't break the scan.
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...sourceFiles(abs));
    else if (SOURCE.test(name)) out.push(abs);
  }
  return out;
}

describe("no text is drawn sideways", () => {
  it("flags each vertical writing mode, in CSS, a Tailwind class, an inline style and a style write", () => {
    const v = "vertical";
    const s = "sideways";
    for (const mode of [`${v}-rl`, `${v}-lr`, `${s}-rl`, `${s}-lr`]) {
      expect(verticalTextHits(`.a { writing-mode: ${mode}; }`)).toEqual([1]);
      expect(verticalTextHits(`<span className="truncate [writing-mode:${mode}]" />`)).toEqual([1]);
      expect(verticalTextHits(`style={{ writingMode: "${mode}" }}`)).toEqual([1]);
      expect(verticalTextHits(`el.style.writingMode = "${mode}";`)).toEqual([1]);
      expect(verticalTextHits(`el.style.setProperty("writing-mode", "${mode}");`)).toEqual([1]);
    }
  });

  it("leaves horizontal text and icon rotation alone", () => {
    expect(verticalTextHits(".a { writing-mode: horizontal-tb; }")).toEqual([]);
    expect(verticalTextHits('<ChevronRight className="h-3 w-3 rotate-90" />')).toEqual([]);
    expect(verticalTextHits(".chevron { transform: rotate(-90deg); }")).toEqual([]);
  });

  it("no source under src/ sets a vertical writing mode", () => {
    const hits: string[] = [];
    for (const abs of sourceFiles(join(REPO, "src"))) {
      const rel = relative(REPO, abs);
      if (rel === SELF) continue;
      for (const line of verticalTextHits(readFileSync(abs, "utf8"))) hits.push(`${rel}:${line}`);
    }
    expect(hits).toEqual([]);
  });
});
