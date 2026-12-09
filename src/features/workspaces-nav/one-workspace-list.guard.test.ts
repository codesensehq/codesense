// SPDX-License-Identifier: MIT
/**
 * With tiles on, the left nav's Workspaces list is the one list of workspaces: the row of
 * workspace pills (the open-work strip and the title bar's pills) is gone and must not come back
 * as a second list beside it. No source outside the tiles-off tray (the kill switch's app) may
 * draw an "Open work" navigation or a strip chip again.
 */
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repo = resolve(__dirname, "../../..");
const src = resolve(repo, "src");

/** The tiles-off tray and its pill, which the kill switch's app still draws. */
const ALLOWED = new Set([
  "src/features/viewer/components/workspace-tray.tsx",
  "src/features/viewer/components/workspace-pill.tsx",
]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(full);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.|test-utils|test-state/.test(full)
      ? [full]
      : [];
  });
}

const SECOND_LIST = [
  /aria-label="Open work"/,
  /data-testid="open-work-strip"/,
  /data-strip-chip=/,
  /\bOpenWorkStrip\b/,
  /\bTopRowPills\b/,
];

describe("one workspace list", () => {
  it("finds a second list of open workspaces", () => {
    expect(SECOND_LIST.some((rx) => rx.test(`<nav aria-label="Open work">`))).toBe(true);
    expect(SECOND_LIST.some((rx) => rx.test(`<div data-testid="workspace-bar-chrome">`))).toBe(
      false,
    );
  });

  it("no source draws the workspace pills beside the Workspaces list", () => {
    const offenders = files(src).flatMap((file) => {
      const rel = relative(repo, file);
      if (ALLOWED.has(rel)) return [];
      const text = readFileSync(file, "utf8");
      return SECOND_LIST.filter((rx) => rx.test(text)).map((rx) => `${rel}: ${rx.source}`);
    });
    expect(offenders).toEqual([]);
  });
});
