// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { rewriteTeamSegment } from "./team-rekey";

interface Row {
  name: string;
  path: string;
  oldName: string;
  newName: string;
  expected: string;
}

// The one team-folder rule, shared with Rust (`windows::item_key::rewrite_team_segment`).
const fixture: { rows: Row[] } = JSON.parse(
  readFileSync(
    resolve(__dirname, "../../../src-tauri/src/windows/fixtures/team-rekey.json"),
    "utf8",
  ),
);

describe("rewriteTeamSegment (shared fixture with Rust) @P1", () => {
  it.each(fixture.rows.map((r) => [r.name, r] as const))("%s", (_, r) => {
    expect(rewriteTeamSegment(r.path, r.oldName, r.newName)).toBe(r.expected);
  });

  it("covers every marker and both tile prefixes", () => {
    const rewritten = fixture.rows.filter((r) => r.expected !== r.path).map((r) => r.expected);
    for (const marker of ["content", "install", "repos", "libraries"]) {
      expect(rewritten.some((p) => p.includes(`/${marker}`))).toBe(true);
    }
    expect(rewritten.some((p) => p.startsWith("agent:"))).toBe(true);
    expect(rewritten.some((p) => p.startsWith("doc:"))).toBe(true);
  });
});
