// SPDX-License-Identifier: MIT
/**
 * Source guards on main's slot: its host files read no team and key by none (the active team is
 * the foreground's business, drawn inside the slot by `GlobalCli`), and none of them publishes
 * the nav model.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(__dirname, "../../..");
/** Main's slot host files. `GlobalCli`, the team foreground it holds, keys its CLIs by team by
 *  design and is not listed. */
const HOST_FILES = [
  "features/shell/slots/slot-frame.tsx",
  "features/shell/slots/workspace-slot.tsx",
];

/** The source with comments blanked, so a mention in prose is not code. */
const code = (file: string) =>
  readFileSync(resolve(src, file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");

const TEAM_READS = [
  /\bgetActiveTeamKey\b/,
  /org-store/,
  /\bbuildTeamKey\b/,
  /\bopenedTeams\b/,
  /\buseTeamRenderGate\b/,
];
const NAV_PUBLISHERS = [/dashboard\/lib/, /nav-model/, /\bnavModelPublish\b/];

describe("main's slot guards", () => {
  it("finds its host files", () => {
    for (const file of HOST_FILES) expect(existsSync(resolve(src, file)), file).toBe(true);
  });

  it.each(HOST_FILES)("%s reads no team", (file) => {
    const source = code(file);
    for (const pattern of TEAM_READS) expect(source, String(pattern)).not.toMatch(pattern);
  });

  it.each(HOST_FILES)("%s imports no nav publisher", (file) => {
    const source = code(file);
    for (const pattern of NAV_PUBLISHERS) expect(source, String(pattern)).not.toMatch(pattern);
  });
});
