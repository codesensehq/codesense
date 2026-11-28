// SPDX-License-Identifier: MIT
/**
 * The usage filter's keys, read from source on every side that takes them: the Rust
 * `Filter` the MCP `session_usage` tool takes, the hosted catalog's `sessionUsage` args and
 * the page bridge's `sessionUsage` key list. A key added on one side and not the others
 * fails here.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";

const REPO_ROOT = resolve(__dirname, "../../../..");
const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");

const camel = (snake: string) => snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** The `pub` fields of the Rust `Filter`, as their camelCase wire names. */
function rustFilterKeys(): string[] {
  const source = read("src-tauri/src/session_usage.rs");
  const body = /pub struct Filter \{([\s\S]*?)\n\}/.exec(source)?.[1];
  if (body === undefined) throw new Error("no Filter struct in session_usage.rs");
  return [...body.matchAll(/^\s*pub (\w+):/gm)].map((m) => camel(m[1]));
}

/** The hosted catalog's `sessionUsage` args. */
function catalogArgs(): string[] {
  const source = read("src-tauri/src/dashboard_publish/catalog.rs");
  const entry = /name: "sessionUsage",[\s\S]*?args: &\[([^\]]*)\]/.exec(source)?.[1];
  if (entry === undefined) throw new Error("no sessionUsage entry in catalog.rs");
  return [...entry.matchAll(/"(\w+)"/g)].map((m) => m[1]);
}

/** The keys the page bridge's `sessionUsage` accepts. */
function bridgeKeys(): string[] {
  const source = read("src/features/dashboard/components/html-bridge.ts");
  const list = /sessionUsage: \(args, ctx\) => \{[\s\S]*?const known = \[([^\]]*)\]/.exec(
    source,
  )?.[1];
  if (list === undefined) throw new Error("no sessionUsage known list in html-bridge.ts");
  return [...list.matchAll(/"(\w+)"/g)].map((m) => m[1]);
}

describe("the usage filter's keys", () => {
  it("are the same for MCP, the hosted catalog and the page bridge", () => {
    const rust = rustFilterKeys().sort();
    expect(catalogArgs().sort()).toEqual(rust);
    expect(bridgeKeys().sort()).toEqual(rust);
  });

  it("take the attribution keys", () => {
    for (const keys of [rustFilterKeys(), catalogArgs(), bridgeKeys()]) {
      expect(keys).toEqual(expect.arrayContaining(["team", "agent", "launchedBy", "workItem"]));
    }
  });
});
