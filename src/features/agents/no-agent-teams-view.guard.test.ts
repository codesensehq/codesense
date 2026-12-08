// SPDX-License-Identifier: MIT
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";

/**
 * There is no "Agent teams" view. This keeps it that way: no source under `src/` titles a view
 * "Agent teams", routes or tabs a `virtual://agent-teams` page, and no shortcut is bound to ⇧⌘R.
 * The mock backend's `?agents=team` worlds and the tests are not app source.
 */

const SRC = resolve(__dirname, "../..");
const SELF = relative(SRC, __filename);
const TEXT = /\.(ts|tsx)$/;
const TEST = /\.test\.(ts|tsx)$/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const abs = join(dir, name);
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...sourceFiles(abs));
    else if (TEXT.test(name) && !TEST.test(name)) out.push(abs);
  }
  return out;
}

const APP_SOURCE = sourceFiles(SRC)
  .map((abs) => relative(SRC, abs))
  .filter((rel) => rel !== SELF && !rel.startsWith("app/mock/"));

const BANNED: Array<[string, RegExp]> = [
  ["an Agent teams title", /Agent teams/],
  ["an agent-teams route or tab", /virtual:\/\/agent-?teams|["'`]agent-?teams["'`]/i],
  ["an Agent teams view id", /AgentTeamsView|agent-teams-view/],
];

describe("there is no Agent teams view", () => {
  it.each(BANNED)("no app source has %s", (_label, pattern) => {
    const hits = APP_SOURCE.filter((rel) => pattern.test(readFileSync(join(SRC, rel), "utf8")));
    expect(hits).toEqual([]);
  });

  it("no shortcut is bound to Shift+Cmd+R", () => {
    const bound = SHORTCUT_ACTIONS.filter((s) =>
      /^CmdOrCtrl\+Shift\+R$/i.test(s.defaultKeystroke ?? ""),
    );
    expect(bound.map((s) => s.id)).toEqual([]);
  });
});
