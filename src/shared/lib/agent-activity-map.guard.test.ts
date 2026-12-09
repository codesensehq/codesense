// SPDX-License-Identifier: MIT
/**
 * One state → mark vocabulary: a session's activity is a `StatusMarkKind` from
 * `shared/lib/status-mark.ts` (`markOfAgentStatus` for a status, `topMark` for a roll-up), and
 * the saved Agents list's row states map to a mark in one place, `agent-row-state.ts`. No other
 * file keeps its own table from a state to a status-mark glyph. A map literal typed
 * `Record<SomeState, StatusMarkKind>`, or `Record<SomeState, "question" | "thinking">`, outside
 * those homes fails here; derive the mark with the shared functions instead. Maps keyed by
 * `string` (marks by session id) are data, not a vocabulary, and pass.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { STATUS_MARKS } from "./status-mark";

const repo = resolve(__dirname, "../../..");
const src = resolve(repo, "src");

/** The homes of the mapping, and the maps that are not about an agent's activity. */
const ALLOWED: Readonly<Record<string, string>> = {
  "src/shared/lib/status-mark.ts": "the one mark vocabulary and its status mapping",
  "src/features/agents/lib/agent-row-state.ts": "the saved Agents list's row states, as marks",
  "src/features/routines/lib/run-status.ts": "a routine run's phase, not an agent's activity",
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(full);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.|test-utils|\.d\.ts$/.test(full)
      ? [full]
      : [];
  });
}

const markLiteral = new RegExp(`"(${STATUS_MARKS.join("|")})"`);

/** Each `Record<Key, Value> = {` map literal in `text`, by its key and value types. */
function stateMarkMaps(text: string): string[] {
  const flat = text.replace(/\s+/g, " ");
  const hits: string[] = [];
  for (const m of flat.matchAll(/Record<\s*([^,<>]+?)\s*,\s*([^=;{}]*?)>+\s*=\s*\{/g)) {
    const [whole, key, value] = m;
    if (key === "string") continue;
    if (/\bStatusMarkKind\b/.test(value) || markLiteral.test(value)) hits.push(whole);
  }
  return hits;
}

describe("agent-activity map guard", () => {
  it("finds a private state → icon table", () => {
    expect(
      stateMarkMaps(`export const STATE_MARK: Record<RowState, StatusMarkKind | null> = {`),
    ).toHaveLength(1);
    expect(
      stateMarkMaps(`const GLYPH: Record<RollMark, "question" | "thinking"> = {\n needs: "x" }`),
    ).toHaveLength(1);
    expect(
      stateMarkMaps(`const T: Readonly<Record<Kind,\n  StatusMarkKind>> = { a: "ready" }`),
    ).toHaveLength(1);
  });

  it("passes per-session data and maps to other things", () => {
    expect(stateMarkMaps(`const out: Record<string, StatusMarkKind> = {};`)).toEqual([]);
    expect(stateMarkMaps(`const WORD: Record<InstanceState, string> = {`)).toEqual([]);
    expect(
      stateMarkMaps(`const A: Record<RowState, RowActivity | null> = { needs: "needs" }`),
    ).toEqual([]);
  });

  it("no file outside the shared mapping keeps its own state → icon table", () => {
    const offenders = files(src).flatMap((file) => {
      const rel = relative(repo, file);
      if (rel in ALLOWED) return [];
      return stateMarkMaps(readFileSync(file, "utf8")).map((hit) => `${rel}: ${hit}`);
    });
    expect(offenders).toEqual([]);
  });

  it("allows only files that exist", () => {
    for (const rel of Object.keys(ALLOWED)) expect(existsSync(resolve(repo, rel)), rel).toBe(true);
  });
});
