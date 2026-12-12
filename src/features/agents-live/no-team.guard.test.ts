// SPDX-License-Identifier: MIT
/**
 * Source guard: Live agents is one flat context. No file under `agents-live/` draws a team chip,
 * heading or filter, and none embeds an HTML page. The same check runs on a checked-in violation
 * fixture, which it must flag.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname);
const FORBIDDEN: readonly RegExp[] = [
  /\bTeamChip\b/,
  /\bteamLabelOf\b/,
  /\bteamName\b/,
  /\bdata-team\b/,
  /["'`]team:/,
  /<iframe\b/,
  /features\/dashboard\//,
];

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
const violations = (text: string) => FORBIDDEN.filter((re) => re.test(code(text))).map(String);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__fixtures__" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("Live agents has no team", () => {
  it("flags the checked-in violation fixture on every rule", () => {
    const fixture = readFileSync(resolve(root, "__fixtures__/team-violation.tsx.txt"), "utf8");
    expect(violations(fixture)).toHaveLength(FORBIDDEN.length);
  });

  it("finds source files to scan", () => {
    expect(sources(root).length).toBeGreaterThan(3);
  });

  it("no source file under agents-live draws a team or embeds a page", () => {
    const found = Object.fromEntries(
      sources(root)
        .map((file) => [file.slice(root.length + 1), violations(readFileSync(file, "utf8"))])
        .filter(([, v]) => v.length > 0),
    );
    expect(found).toEqual({});
  });
});
