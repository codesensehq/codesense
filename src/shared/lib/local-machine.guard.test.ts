// SPDX-License-Identifier: MIT
/**
 * The app names the machine it runs on through `local-machine.ts`, so it reads
 * "This computer" off macOS. No other app copy may say "this Mac" or the bare
 * noun "Mac".
 *
 * Same scanner and scope as the shortcut-glyph guard: the strings, template text
 * and JSX text of every non-test `.ts`/`.tsx` file under `src/` (mocks, fixtures
 * and generated files excluded). Comments are not copy. `isMac`, `macOS` and
 * `each_mac` do not match `\bMac\b`; "this machine" is a different word.
 */
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

import {
  alternatives,
  copyStrings,
  filesDropped,
  filesMentioning,
  keptByNeedle,
} from "./__test-utils__/copy-strings";

const ROOT = resolve(__dirname, "../../..");
const HELPER = join(ROOT, "src/shared/lib/local-machine.ts");
// Keep NEEDLE in step with these bans: a sample of each alternative is checked against both below.
const THIS_MAC = /\bthis mac\b/i;
const MAC_NOUN = /\bMac\b/;
const BANS = [THIS_MAC, MAC_NOUN];
// Both bans hold the word "mac" whole, with the bans' own word bounds: a template's parts join
// with a space, and a quote, `>`, `}` or `$` beside a copy string is not a word character.
const NEEDLE = (text: string) => /\bmac\b/i.test(text);
const SAMPLES: Record<string, string> = {
  "\\bthis mac\\b": "Kept on This Mac",
  "\\bMac\\b": "each teammate's Mac",
};
const inScope = (path: string) => path !== HELPER && !path.endsWith(".generated.ts");

/**
 * Copy that keeps the word on purpose, by file and text, each with its reason.
 * Kept short: anything here is not named through the helper.
 */
const ALLOWED: ReadonlyArray<{ file: string; text: RegExp; why: string }> = [];

function macHits(path: string, text?: string): string[] {
  const file = relative(ROOT, path);
  return copyStrings(path, text)
    .filter(({ text: copy }) => THIS_MAC.test(copy) || MAC_NOUN.test(copy))
    .filter(({ text: copy }) => !ALLOWED.some((a) => a.file === file && a.text.test(copy)))
    .map(({ line, text: copy }) => `${file}:${line}: ${copy.replace(/\s+/g, " ")}`);
}

describe("the local machine is named only through local-machine.ts", () => {
  // The needle can't tell copy from code or comments, so this still parses the ~100 files
  // whose text holds the word "Mac", viewer-store.ts and commands.ts among them: ~300 ms
  // alone, past 5 s when many suites share the CPU.
  it('no app copy outside the helper says "this Mac" or "Mac"', () => {
    const hits = filesMentioning(join(ROOT, "src"), NEEDLE)
      .filter(({ path }) => inScope(path))
      .flatMap(({ path, text }) => macHits(path, text));
    expect(hits).toEqual([]);
  }, 15_000);

  it('catches "this Mac" in any case and the noun "Mac", but not a comment or another word', () => {
    // Each planted hit, escaped and line-continued forms included, passes the needle on its own.
    const hits = [
      'const a = "Kept on This Mac";',
      "const b = `runs on each teammate's Mac`;",
      "const c = <span>THIS MAC</span>;",
      String.raw`const e = "kept on this M\x61c";`,
      'const f = "kept on this Ma\\\nc";',
      String.raw`const g = "kept on this M\ac";`,
    ];
    for (const hit of hits) expect(keptByNeedle(hit, NEEDLE)).toBe(hit);
    const planted = [
      "// kept on this Mac (a comment)",
      ...hits,
      'const d = "this machine, macOS, isMac, each_mac, Macintosh, MAC address";',
    ].join("\n");
    expect(macHits(join(ROOT, "src/planted.tsx"), planted)).toEqual([
      "src/planted.tsx:2: Kept on This Mac",
      "src/planted.tsx:3: runs on each teammate's Mac",
      "src/planted.tsx:4: THIS MAC",
      "src/planted.tsx:5: kept on this Mac",
      "src/planted.tsx:6: kept on this Mac",
      "src/planted.tsx:8: kept on this Mac",
    ]);
  });

  it("the needle passes a sample of each alternative of the bans", () => {
    expect(Object.keys(SAMPLES)).toEqual(BANS.flatMap((ban) => alternatives(ban)));
    for (const ban of BANS) {
      for (const alternative of alternatives(ban)) {
        expect(new RegExp(alternative, ban.flags).test(SAMPLES[alternative])).toBe(true);
        expect(NEEDLE(SAMPLES[alternative])).toBe(true);
      }
    }
  });

  it.runIf(process.env.COPY_SCAN_AGREEMENT)("the needle drops no file the full scan flags", () => {
    const dropped = filesDropped(join(ROOT, "src"), NEEDLE).filter(inScope);
    expect(dropped.flatMap((path) => macHits(path))).toEqual([]);
  });
});
