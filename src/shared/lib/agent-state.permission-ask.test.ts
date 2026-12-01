// SPDX-License-Identifier: MIT
/**
 * The ask a `PermissionRequest` carries is kept beside the session's agent record for as long as
 * that approval is open, and goes with it: the hooks that clear the record's approval
 * (`hookClearsPermission`) clear the ask, a sibling `PreToolUse` doesn't, an `ask_user` over it
 * (no hook) leaves it, and the session's end ends it. The entry keeps the last cleared ask and
 * what cleared it, for the card's resolved line.
 */
import { describe, expect, it } from "vitest";

import {
  advanceCarriedAsk,
  type CarriedAsk,
  type CarriedAskInput,
  type ClaudeHookEvent,
} from "./agent-state";
import { asPermissionAsk, type PermissionAsk } from "./permission-ask";

const ASK: PermissionAsk = {
  runtime: "claude",
  tool: "Bash",
  preview: { kind: "command", text: "touch created.txt", cut: false, lines: 1 },
  choices: [
    { id: "allow-once", label: "Allow once", keys: "1" },
    { id: "deny", label: "No, tell it what to do", keys: "\x1b" },
  ],
  at_ms: 1_000,
};

const hook = (event: ClaudeHookEvent, ask?: PermissionAsk): CarriedAskInput => ({
  kind: "hook",
  event,
  ...(ask ? { ask } : {}),
});

function run(...inputs: CarriedAskInput[]): CarriedAsk | undefined {
  let entry: CarriedAsk | undefined;
  inputs.forEach((input, i) => {
    entry = advanceCarriedAsk(entry, input, 10 + i);
  });
  return entry;
}

const asked = () => [hook("UserPromptSubmit"), hook("PreToolUse"), hook("PermissionRequest", ASK)];

describe("the carried permission ask", () => {
  it("is kept from its PermissionRequest", () => {
    expect(run(...asked())).toEqual({ ask: ASK });
  });

  it.each<ClaudeHookEvent>(["PostToolUse", "UserPromptSubmit", "Stop", "SessionEnd"])(
    "clears on %s, which names itself as the clearing hook",
    (event) => {
      expect(run(...asked(), hook(event))).toEqual({ cleared: { ask: ASK, by: event, atMs: 13 } });
    },
  );

  it("survives a sibling PreToolUse, unchanged", () => {
    const entry = run(...asked());
    expect(advanceCarriedAsk(entry, hook("PreToolUse"), 20)).toBe(entry);
  });

  it("ends with the session", () => {
    expect(run(...asked(), { kind: "exit" })).toEqual({
      cleared: { ask: ASK, by: "exit", atMs: 13 },
    });
  });

  it("is replaced by a later PermissionRequest's, the earlier one cleared by it", () => {
    const next = { ...ASK, tool: "Edit", at_ms: 2_000 };
    expect(run(...asked(), hook("PermissionRequest", next))).toEqual({
      ask: next,
      cleared: { ask: ASK, by: "PermissionRequest", atMs: 13 },
    });
  });

  it("keeps the last cleared ask once a new one opens", () => {
    const next = { ...ASK, at_ms: 2_000 };
    expect(run(...asked(), hook("PostToolUse"), hook("PermissionRequest", next))).toEqual({
      ask: next,
      cleared: { ask: ASK, by: "PostToolUse", atMs: 13 },
    });
  });

  it("is not kept from a PermissionRequest that carried none", () => {
    expect(run(hook("PermissionRequest"))).toBeUndefined();
  });

  it("changes nothing with no ask open", () => {
    const cleared = run(...asked(), hook("Stop"));
    expect(advanceCarriedAsk(cleared, hook("Stop"), 30)).toBe(cleared);
    expect(advanceCarriedAsk(cleared, { kind: "exit" }, 30)).toBe(cleared);
  });

  it("parses only the carried shape", () => {
    expect(asPermissionAsk(JSON.parse(JSON.stringify(ASK)))).toEqual(ASK);
    expect(asPermissionAsk({ ...ASK, preview: { ...ASK.preview, kind: "html" } })).toBeNull();
    expect(asPermissionAsk({ ...ASK, choices: [{ id: "x" }] })).toBeNull();
    expect(asPermissionAsk(null)).toBeNull();
  });
});
