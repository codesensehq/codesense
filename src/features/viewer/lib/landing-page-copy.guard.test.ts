// SPDX-License-Identifier: MIT
/**
 * The team's first page is its landing page; "starter" means only a group's
 * starter. So no string literal, template literal or JSX text under `src/`
 * (tests, mocks and fixtures excluded) may say "starter page". Comments and
 * identifiers are not copy and stay exempt.
 */
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

import {
  alternatives,
  copyStrings,
  filesDropped,
  filesMentioning,
  keptByNeedle,
} from "@/shared/lib/__test-utils__/copy-strings";

const ROOT = resolve(__dirname, "../../../..");
// Keep NEEDLE in step with BANNED: a sample of each alternative is checked against both below.
const BANNED = /starter page/i;
// Every hit holds "starter" whole: a template's parts join with a space, so no word spans a `${}`.
const NEEDLE = (text: string) => /starter/i.test(text);
const SAMPLES: Record<string, string> = { "starter page": "Set as Starter Page" };

const hitsIn = (path: string, text?: string) =>
  copyStrings(path, text)
    .filter(({ text }) => BANNED.test(text))
    .map(({ line, text }) => `${relative(ROOT, path)}:${line}: ${text.replace(/\s+/g, " ")}`);

describe("app copy calls the team's first page its landing page", () => {
  it("no user-facing string says starter page", () => {
    expect(
      filesMentioning(join(ROOT, "src"), NEEDLE).flatMap(({ path, text }) => hitsIn(path, text)),
    ).toEqual([]);
  });

  it("the scan catches the old label, and skips comments", () => {
    // Each planted hit, escaped and line-continued forms included, passes the needle on its own.
    const planted = [
      'export const label = "Set as team starter page";',
      "export const Item = () => <span>Clear starter page</span>;",
      String.raw`export const escaped = "Set as St\u0061rter Page";`,
      'export const continued = "Set as st\\\narter page";',
      String.raw`export const identity = "Set as st\arter page";`,
    ];
    for (const hit of planted) expect(keptByNeedle(hit, NEEDLE)).toBe(hit);
    const fixture = ["// Set as team starter page: a comment, exempt.", ...planted].join("\n");
    expect(hitsIn(join(ROOT, "src/fixture.tsx"), fixture)).toEqual([
      "src/fixture.tsx:2: Set as team starter page",
      "src/fixture.tsx:3: Clear starter page",
      "src/fixture.tsx:4: Set as Starter Page",
      "src/fixture.tsx:5: Set as starter page",
      "src/fixture.tsx:7: Set as starter page",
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
