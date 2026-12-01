// SPDX-License-Identifier: MIT
/**
 * Shortcut labels render through `keystroke.ts`'s formatters, so they read
 * `Ctrl+…` off macOS. No other app copy may spell a macOS key glyph.
 *
 * Scans the strings, template text and JSX text of every non-test `.ts`/`.tsx`
 * file under `src/` (mocks, fixtures and generated files excluded); comments
 * are not copy and may name glyphs.
 */
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

import {
  copyStrings,
  filesDropped,
  filesMentioning,
  keptByNeedle,
} from "../__test-utils__/copy-strings";

const ROOT = resolve(__dirname, "../../../..");
const FORMATTER = join(ROOT, "src/shared/lib/shortcuts/keystroke.ts");
const GLYPH = /[⌘⌥⇧⌃↵↩]/;
// A hit holds a glyph, written or escaped.
const NEEDLE = (text: string) => GLYPH.test(text);
const inScope = (path: string) => path !== FORMATTER && !path.endsWith(".generated.ts");

function glyphHits(path: string, text?: string): string[] {
  return copyStrings(path, text)
    .filter(({ text: copy }) => GLYPH.test(copy))
    .map(({ line, text: copy }) => `${relative(ROOT, path)}:${line}: ${copy}`);
}

describe("shortcut glyphs come only from the keystroke formatters", () => {
  // The needle can't tell copy from code or comments, so this still parses the ~100 files
  // whose text holds a glyph, viewer-store.ts and commands.ts among them: ~300 ms
  // alone, past 5 s when many suites share the CPU.
  it("no app copy outside keystroke.ts spells ⌘ ⌥ ⇧ ⌃ ↵ or ↩", () => {
    const hits = filesMentioning(join(ROOT, "src"), NEEDLE)
      .filter(({ path }) => inScope(path))
      .flatMap(({ path, text }) => glyphHits(path, text));
    expect(hits).toEqual([]);
  }, 15_000);

  it("catches a planted literal, a lone glyph chord and JSX text, but not a comment", () => {
    // Each planted hit, an escaped glyph included, passes the needle on its own.
    const hits = [
      'const a = "Save (⌘S)";',
      'const b = "⌘N";',
      "const c = `Send ${x} ⇧↵`;",
      "const d = <kbd>⌃G</kbd>;",
      String.raw`const e = "\u2318K";`,
    ];
    for (const hit of hits) expect(keptByNeedle(hit, NEEDLE)).toBe(hit);
    const planted = ["// ⌘K in a comment is fine", ...hits].join("\n");
    expect(glyphHits(join(ROOT, "src/planted.tsx"), planted)).toEqual([
      "src/planted.tsx:2: Save (⌘S)",
      "src/planted.tsx:3: ⌘N",
      "src/planted.tsx:4: Send   ⇧↵",
      "src/planted.tsx:5: ⌃G",
      "src/planted.tsx:6: ⌘K",
    ]);
  });

  it.runIf(process.env.COPY_SCAN_AGREEMENT)("the needle drops no file the full scan flags", () => {
    const dropped = filesDropped(join(ROOT, "src"), NEEDLE).filter(inScope);
    expect(dropped.flatMap((path) => glyphHits(path))).toEqual([]);
  });
});
