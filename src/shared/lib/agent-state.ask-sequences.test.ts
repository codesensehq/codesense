// SPDX-License-Identifier: MIT
/**
 * The card's ask fold and the app's held ask fold the same hook sequences to the same ask: the
 * table is shared with the app's own run of it (`agent_state.rs`, `ask_hook`).
 */
import { describe, expect, it } from "vitest";

import table from "../../../src-tauri/src/http/routes/fixtures/claude-hooks/ask-sequences.json";
import {
  advanceCarriedAsk,
  type CarriedAsk,
  type CarriedAskInput,
  type ClaudeHookEvent,
} from "./agent-state";
import type { PermissionAsk } from "./permission-ask";

interface Step {
  hook?: string;
  cli?: string;
  ask?: string;
  input?: boolean;
}

const askOf = (tool: string, atMs: number): PermissionAsk => ({
  runtime: "claude",
  tool,
  preview: { kind: "none", text: "", cut: false, lines: 0 },
  choices: [],
  at_ms: atMs,
});

function inputOf(step: Step, n: number): CarriedAskInput {
  if (step.input) return { kind: "input" };
  return {
    kind: "hook",
    event: step.hook as ClaudeHookEvent,
    ...(step.ask ? { ask: askOf(step.ask, 1_000 * (n + 1)) } : {}),
    ...(step.cli ? { cliSession: step.cli } : {}),
  };
}

/** The entry as the table names it: the held ask, how the last one ended, or none. */
function folded(entry: CarriedAsk | undefined): unknown {
  if (entry?.ask) {
    return {
      held: { tool: entry.ask.tool, hold: entry.held ?? null, cli: entry.askCli ?? null },
    };
  }
  if (entry?.cleared) return { dropped: entry.cleared.by === "input" ? "input" : "hook" };
  return { none: true };
}

describe("the shared hook sequences", () => {
  it.each(table.cases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const entry = (c.steps as Step[]).reduce<CarriedAsk | undefined>(
      (prev, step, n) => advanceCarriedAsk(prev, inputOf(step, n), 10_000 + n),
      undefined,
    );
    expect(folded(entry)).toEqual(c.expected);
  });
});
