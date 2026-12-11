// SPDX-License-Identifier: MIT
/**
 * Source guards on main's slot: its host files read no team and key by none (the active team is
 * the foreground's business, drawn inside the slot by `GlobalCli`), and none of them publishes
 * the nav model. Every file in this folder is named below, so a new one is sorted before it lands.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const dir = resolve(__dirname);
/** Main's slot host files. */
const HOST_FILES = ["slot-frame.tsx", "workspace-slot.tsx", "slot-areas.ts"];
/** Allowed to key by team: the team foreground's chrome, which keys its hosted CLIs by team by
 *  design until the foreground keys by workspace. */
const ALLOWED = ["foreground-chrome.tsx"];
/** What an area's label and empty states read (`use-area-state.ts`): it reads the context repo,
 *  to leave on a switch, so it is not a host file. */
const AREA_STATE = ["use-area-state.ts"];
/** The dashboard and nav slots, which share the folder and are not main's slot. */
const OTHER = [
  "dashboard-tile-body.tsx",
  "dock-slot-host.tsx",
  "file-nav-slot-host.tsx",
  "native-slot-context.tsx",
  // What the right and bottom panes show, as an agent's pane_open sets it: it hosts no area.
  "pane-workspaces.ts",
  "reveal-slot.ts",
  "single-slot-dashboard.ts",
  "slot-dashboard-host.tsx",
  "slot-debug.ts",
  // A first launch's slot defaults, placed through `placeInArea`: it hosts no area.
  "slot-defaults.ts",
  "slot-fallback-strip.tsx",
  "slot-registry.ts",
];

/** The source with comments blanked, so a mention in prose is not code. */
const code = (file: string) =>
  readFileSync(resolve(dir, file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");

const TEAM_READS = [
  /\bgetActiveTeamKey\b/,
  /org-store/,
  /\bbuildTeamKey\b/,
  /\bopenedTeams\b/,
  /\buseTeamRenderGate\b/,
];
const NAV_PUBLISHERS = [/dashboard\/lib/, /nav-model/, /\bnavModelPublish\b/];

describe("main's slot guards", () => {
  it("finds its host files and the allowed one", () => {
    for (const file of [...HOST_FILES, ...ALLOWED, ...AREA_STATE])
      expect(existsSync(resolve(dir, file)), file).toBe(true);
  });

  it("names every source file in the folder", () => {
    const named = new Set([...HOST_FILES, ...ALLOWED, ...AREA_STATE, ...OTHER]);
    const unlisted = readdirSync(dir).filter(
      (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !named.has(file),
    );
    expect(unlisted).toEqual([]);
  });

  it.each(HOST_FILES)("%s reads no team", (file) => {
    const source = code(file);
    for (const pattern of TEAM_READS) expect(source, String(pattern)).not.toMatch(pattern);
  });

  it.each([...HOST_FILES, ...ALLOWED, ...AREA_STATE])("%s imports no nav publisher", (file) => {
    const source = code(file);
    for (const pattern of NAV_PUBLISHERS) expect(source, String(pattern)).not.toMatch(pattern);
  });
});
