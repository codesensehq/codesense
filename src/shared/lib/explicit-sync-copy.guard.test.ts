// SPDX-License-Identifier: MIT
/**
 * SW-XS-11: no automatic sync anywhere. Content reaches a workspace only when a
 * worktree is created, when an agent launch prepares it, or by an explicit MCP
 * call — so no user-facing string in the app may promise projection,
 * materialization, delivery to "every worktree", or keeping things "in sync".
 *
 * Scans every string literal, template literal and JSX text in `src/` (tests,
 * mocks and fixtures excluded). Strings without whitespace are identifiers
 * (event fields, test ids), not copy, and are skipped.
 */
import { join, relative, resolve } from "path";
import { describe, expect, it, vi } from "vitest";

import {
  alternatives,
  copyStrings,
  filesDropped,
  filesMentioning,
  keptByNeedle,
} from "./__test-utils__/copy-strings";

// The needle below still keeps about a quarter of src/ ("keep" and "sync" are common in code),
// so this scan parses ~400 files: well under a second alone, far longer on a loaded CI runner.
vi.setConfig({ testTimeout: 20_000 });

const ROOT = resolve(__dirname, "../../..");
// Keep NEEDLE in step with BANNED: a sample of each alternative is checked against both below.
const BANNED =
  /projected|materializ|propagat|every worktree|every workspace|fan(s|ned|ning)?[ -]?out|\bkeeps?\b[^.]{0,40}\bin sync|kept in sync/i;

// BANNED's alternatives by the words each needs, with BANNED's flag and none of its anchors. A
// template's parts join with a space, so a phrase is whole in the text or split at a `${…}`.
const NEEDLE = (text: string) =>
  /projected|materializ|propagat/i.test(text) ||
  /every (worktree|workspace)/i.test(text) ||
  (/every\$\{/i.test(text) && /\}(worktree|workspace)/i.test(text)) ||
  /fan(s|ned|ning)?[ -]?out/i.test(text) ||
  (/fan(s|ned|ning)?\$\{/i.test(text) && /\}out/i.test(text)) ||
  (/keep|kept/i.test(text) && /sync/i.test(text));
const SAMPLES: Record<string, string> = {
  projected: "Changes are projected",
  materializ: "Files materialize there",
  propagat: "Edits propagate",
  "every worktree": "Copied to every worktree",
  "every workspace": "Copied to every workspace",
  "fan(s|ned|ning)?[ -]?out": "It fans out",
  "\\bkeeps?\\b[^.]{0,40}\\bin sync": "It keeps your notes in sync",
  "kept in sync": "Notes are kept in sync",
};

/** Copy only: a string without whitespace is an identifier (an event field, a test id). */
const phrases = (path: string, text?: string) =>
  copyStrings(path, text).filter(({ text }) => /\s/.test(text.trim()));

const hitsIn = (path: string, text?: string) =>
  phrases(path, text)
    .filter(({ text }) => BANNED.test(text))
    .map(({ line, text }) => `${relative(ROOT, path)}:${line}: ${text.replace(/\s+/g, " ")}`);

describe("app copy promises no automatic sync (SW-XS-11)", () => {
  it("no user-facing string says projected, materialize, every worktree or in sync", () => {
    const hits = filesMentioning(join(ROOT, "src"), NEEDLE).flatMap(({ path, text }) =>
      hitsIn(path, text),
    );
    expect(hits).toEqual([]);
  });

  it("the scan sees strings (it would catch a regression)", () => {
    const strings = phrases(join(ROOT, "src/shared/lib/onboarding-copy.ts"));
    expect(strings.some(({ text }) => text.includes("their definition declares"))).toBe(true);
    expect(BANNED.test("codesense keeps its context in sync")).toBe(true);
    expect(BANNED.test("propagate the deletion to every projected copy")).toBe(true);
    expect(BANNED.test("it fans out to every workspace")).toBe(true);
  });

  it("catches planted copy, escaped and continued forms included, but not a comment", () => {
    // Each planted hit passes the needle on its own.
    const hits = [
      'const a = "Notes are kept in synchronization";',
      String.raw`const b = "Copied.\nEvery worktree gets it";`,
      "const c = <p>It fans out to each team</p>;",
      String.raw`const d = "Changes are pr\x6fjected";`,
      'const e = "Your notes are kept in sy\\\nnc";',
      String.raw`const f = "Changes are pro\jected";`,
      "const g = `Copied to every$" + "{n}worktree`;",
      "const h = `It fans$" + "{n}out`;",
    ];
    for (const hit of hits) expect(keptByNeedle(hit, NEEDLE)).toBe(hit);
    const planted = ["// keeps every worktree in sync: a comment, exempt.", ...hits].join("\n");
    expect(hitsIn(join(ROOT, "src/planted.tsx"), planted)).toEqual([
      "src/planted.tsx:2: Notes are kept in synchronization",
      "src/planted.tsx:3: Copied. Every worktree gets it",
      "src/planted.tsx:4: It fans out to each team",
      "src/planted.tsx:5: Changes are projected",
      "src/planted.tsx:6: Your notes are kept in sync",
      "src/planted.tsx:8: Changes are projected",
      "src/planted.tsx:9: Copied to every worktree",
      "src/planted.tsx:10: It fans out",
    ]);
  });

  it("the needle passes a sample of each alternative of the ban", () => {
    expect(Object.keys(SAMPLES)).toEqual(alternatives(BANNED));
    for (const alternative of alternatives(BANNED)) {
      expect(new RegExp(alternative, BANNED.flags).test(SAMPLES[alternative])).toBe(true);
      expect(NEEDLE(SAMPLES[alternative])).toBe(true);
    }
  });

  it.runIf(process.env.COPY_SCAN_AGREEMENT)("the needle drops no file the full scan flags", () => {
    expect(filesDropped(join(ROOT, "src"), NEEDLE).flatMap((path) => hitsIn(path))).toEqual([]);
  });
});
