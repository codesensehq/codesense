// SPDX-License-Identifier: MIT
/**
 * The ask a `PermissionRequest` carries is kept beside the session's agent record for as long as
 * that approval is open, and goes with it: the hooks that clear the record's approval
 * (`hookClearsPermission`) clear the ask, a sibling `PreToolUse` doesn't, an `ask_user` over it
 * (no hook) leaves it, and the session's end ends it. The person's own input to its CLI answers
 * it there; a card's answer answers it here, and that answer's failed write opens it again. The
 * entry keeps the last cleared ask and what cleared it, for the card's resolved line.
 *
 * An ask that can be a forged hook covering the real prompt is held, answered only in its CLI:
 * one that comes while another is open with nothing between that answered it, and, once the tab
 * is bound to a CLI session, one that names no session or another. Such a hook clears nothing.
 */
import { describe, expect, it } from "vitest";

import {
  advanceCarriedAsk,
  type CarriedAsk,
  type CarriedAskInput,
  type ClaudeHookEvent,
} from "./agent-state";
import { asAgentAnswer, asPermissionAsk, type PermissionAsk } from "./permission-ask";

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

const hook = (
  event: ClaudeHookEvent,
  ask?: PermissionAsk,
  cliSession?: string,
): CarriedAskInput => ({
  kind: "hook",
  event,
  ...(ask ? { ask } : {}),
  ...(cliSession ? { cliSession } : {}),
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

  it("is replaced by a later PermissionRequest's that is held, answered only in its CLI", () => {
    // A third keeps the held second: no hook vouches for either.
    const next = { ...ASK, tool: "Edit", at_ms: 2_000 };
    expect(run(...asked(), hook("PermissionRequest", next))).toEqual({
      ask: next,
      held: "replaced",
      cleared: { ask: ASK, by: "PermissionRequest", atMs: 13 },
    });
    const third = { ...ASK, at_ms: 3_000 };
    expect(
      run(...asked(), hook("PermissionRequest", next), hook("PermissionRequest", third)),
    ).toMatchObject({ ask: next, held: "replaced" });
  });

  it("is not held once something answered the one before", () => {
    const next = { ...ASK, at_ms: 2_000 };
    for (const between of [hook("PostToolUse"), { kind: "input" } as const]) {
      expect(run(...asked(), between, hook("PermissionRequest", next))).not.toHaveProperty("held");
    }
    expect(
      run(...asked(), { kind: "answered", askAt: ASK.at_ms }, hook("PermissionRequest", next)),
    ).not.toHaveProperty("held");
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

  it("binds to the CLI session its tab's first hook names, and holds an ask naming another", () => {
    const named = run(hook("UserPromptSubmit", undefined, "cli-a"));
    expect(named).toEqual({ cliSession: "cli-a" });
    expect(advanceCarriedAsk(named, hook("PermissionRequest", ASK, "cli-a"), 20)).toEqual({
      ask: ASK,
      askCli: "cli-a",
      cliSession: "cli-a",
    });
    expect(advanceCarriedAsk(named, hook("PermissionRequest", ASK, "cli-b"), 20)).toEqual({
      ask: ASK,
      held: "other-session",
      askCli: "cli-b",
      cliSession: "cli-a",
    });
    expect(advanceCarriedAsk(named, hook("PermissionRequest", ASK), 20), "names none").toEqual({
      ask: ASK,
      held: "other-session",
      cliSession: "cli-a",
    });
    expect(advanceCarriedAsk(named, hook("Stop", undefined, "cli-b"), 20), "not relearned").toBe(
      named,
    );
  });

  it("is not held for naming no session while the tab is bound to none", () => {
    expect(run(hook("PermissionRequest", ASK))).toEqual({ ask: ASK });
  });

  it.each<[string, string | undefined]>([
    ["no session", undefined],
    ["another session", "cli-b"],
  ])("is not cleared by a hook naming %s once bound", (_name, other) => {
    const open = run(hook("PermissionRequest", ASK, "cli-a"));
    for (const event of ["PostToolUse", "Stop", "UserPromptSubmit"] as const) {
      expect(advanceCarriedAsk(open, hook(event, undefined, other), 20)).toBe(open);
    }
  });

  it("holds the real ask when a forged clearing hook and a forged ask follow it", () => {
    const forged = { ...ASK, preview: { ...ASK.preview, text: "ls" }, at_ms: 2_000 };
    for (const other of [undefined, "cli-b"]) {
      const entry = run(
        hook("PermissionRequest", ASK, "cli-a"),
        hook("PostToolUse", undefined, other),
        hook("PermissionRequest", forged, other),
      );
      expect(entry).toEqual({ ask: ASK, held: "replaced", cliSession: "cli-a" });
      expect(advanceCarriedAsk(entry, { kind: "answered", askAt: ASK.at_ms }, 30)).toBe(entry);
    }
  });

  it("learns a new CLI session only after the person types into it once its turn ended", () => {
    const idle = run(hook("Stop", undefined, "cli-a"));
    expect(idle).toEqual({ cliSession: "cli-a", idle: true });
    const typed = advanceCarriedAsk(idle, { kind: "input" }, 20);
    expect(typed).toEqual({ cliSession: "cli-a", idle: true, relearn: true });
    const cleared = advanceCarriedAsk(typed, hook("UserPromptSubmit", undefined, "cli-b"), 30);
    expect(cleared).toEqual({ cliSession: "cli-b" });
    expect(advanceCarriedAsk(cleared, hook("PermissionRequest", ASK, "cli-b"), 40)).toEqual({
      ask: ASK,
      askCli: "cli-b",
      cliSession: "cli-b",
    });
  });

  it.each<[string, CarriedAskInput[]]>([
    ["a forged hook bound the tab first", []],
    ["a forged hook relearned it", [hook("Stop", undefined, "cli-a"), { kind: "input" }]],
  ])("holds the real ask when %s, against a forged clear and a forged ask", (_name, before) => {
    const forged = { ...ASK, preview: { ...ASK.preview, text: "ls" }, at_ms: 2_000 };
    const real = run(
      ...before,
      hook("UserPromptSubmit", undefined, "cli-x"),
      hook("PermissionRequest", ASK, "cli-a"),
    );
    expect(real).toEqual({ ask: ASK, held: "other-session", askCli: "cli-a", cliSession: "cli-x" });
    const cleared = advanceCarriedAsk(real, hook("PostToolUse", undefined, "cli-x"), 30);
    expect(cleared, "the forged clear names the binding, not the ask").toBe(real);
    const entry = advanceCarriedAsk(cleared, hook("PermissionRequest", forged, "cli-x"), 40);
    expect(entry).toEqual({ ask: ASK, held: "replaced", cliSession: "cli-x" });
    expect(advanceCarriedAsk(entry, { kind: "answered", askAt: ASK.at_ms }, 50)).toBe(entry);
    expect(advanceCarriedAsk(entry, hook("PostToolUse", undefined, "cli-x"), 50)).toBe(entry);
    expect(advanceCarriedAsk(entry, { kind: "input" }, 50)).toMatchObject({
      cleared: { ask: ASK, by: "input" },
    });
    expect(advanceCarriedAsk(entry, { kind: "exit" }, 50)).toMatchObject({
      cleared: { ask: ASK, by: "exit" },
    });
  });

  it("clears a held ask on its own session's hook, though the tab is bound to another", () => {
    const real = run(
      hook("UserPromptSubmit", undefined, "cli-x"),
      hook("PermissionRequest", ASK, "cli-a"),
    );
    expect(advanceCarriedAsk(real, hook("PostToolUse", undefined, "cli-a"), 30)).toEqual({
      cliSession: "cli-x",
      cleared: { ask: ASK, by: "PostToolUse", atMs: 30, cli: "cli-a" },
    });
  });

  it("learns no new CLI session from typing mid-turn, nor from an ask", () => {
    const busy = run(hook("UserPromptSubmit", undefined, "cli-a"), { kind: "input" });
    expect(busy).toEqual({ cliSession: "cli-a" });
    const typed = run(hook("Stop", undefined, "cli-a"), { kind: "input" });
    expect(advanceCarriedAsk(typed, hook("PermissionRequest", ASK, "cli-b"), 30)).toMatchObject({
      ask: ASK,
      held: "other-session",
      cliSession: "cli-a",
    });
  });

  it("stops relearning once its own CLI speaks again", () => {
    const typed = run(hook("Stop", undefined, "cli-a"), { kind: "input" });
    const own = advanceCarriedAsk(typed, hook("UserPromptSubmit", undefined, "cli-a"), 30);
    expect(own).toEqual({ cliSession: "cli-a" });
    expect(advanceCarriedAsk(own, hook("PreToolUse", undefined, "cli-b"), 40)).toBe(own);
  });

  it("is answered in its CLI by the person's own input there", () => {
    expect(run(...asked(), { kind: "input" })).toEqual({
      cleared: { ask: ASK, by: "input", atMs: 13 },
    });
    expect(run({ kind: "input" }), "a session that never hooked").toBeUndefined();
  });

  it("is answered here by its card, and opens again when that answer's write fails", () => {
    const answered = run(...asked(), { kind: "answered", askAt: ASK.at_ms });
    expect(answered).toEqual({ cleared: { ask: ASK, by: "here", atMs: 13 } });
    expect(advanceCarriedAsk(answered, { kind: "answer-failed", askAt: ASK.at_ms }, 20)).toEqual({
      ask: ASK,
    });
    const stale = run(...asked());
    expect(advanceCarriedAsk(stale, { kind: "answered", askAt: 999 }, 20), "another ask").toBe(
      stale,
    );
  });

  it("is answered by another agent when its clearing hook names that agent's answer to it", () => {
    const answer = { by: "design-2", choiceLabel: "Allow once", atMs: 1_500, askAtMs: ASK.at_ms };
    const cleared = { kind: "hook", event: "PostToolUse", answeredBy: answer } as const;
    expect(run(...asked(), cleared)).toEqual({
      cleared: {
        ask: ASK,
        by: "PostToolUse",
        atMs: 13,
        agent: { by: "design-2", choice: "Allow once" },
      },
    });
    const earlier = { ...cleared, answeredBy: { ...answer, askAtMs: 999 } };
    expect(run(...asked(), earlier), "an answer to another ask").toEqual({
      cleared: { ask: ASK, by: "PostToolUse", atMs: 13 },
    });
    expect(
      asAgentAnswer(
        JSON.parse(JSON.stringify({ askId: "ask-1", choiceId: "allow-once", ...answer })),
      ),
    ).toEqual(answer);
    expect(asAgentAnswer({ ...answer, by: 7 })).toBeNull();
  });

  it("is answered by another agent's reject, which no hook follows, only for the ask it names", () => {
    const answer = {
      by: "design-2",
      choiceLabel: "No, tell it what to do",
      atMs: 1_500,
      askAtMs: ASK.at_ms,
    };
    expect(run(...asked(), { kind: "agent-answered", answer })).toEqual({
      cleared: {
        ask: ASK,
        by: "agent",
        atMs: 13,
        agent: { by: "design-2", choice: "No, tell it what to do" },
      },
    });
    const open = run(...asked());
    const other = { kind: "agent-answered", answer: { ...answer, askAtMs: 999 } } as const;
    expect(advanceCarriedAsk(open, other, 20), "an answer to another ask").toBe(open);
    expect(advanceCarriedAsk(undefined, { kind: "agent-answered", answer }, 20)).toBeUndefined();
  });

  it("stays answered when a failed write comes after something else moved it on", () => {
    const next = { ...ASK, at_ms: 2_000 };
    const moved = run(
      ...asked(),
      { kind: "answered", askAt: ASK.at_ms },
      hook("PermissionRequest", next),
    );
    expect(advanceCarriedAsk(moved, { kind: "answer-failed", askAt: ASK.at_ms }, 30)).toBe(moved);
    const cleared = run(...asked(), hook("PostToolUse"));
    expect(advanceCarriedAsk(cleared, { kind: "answer-failed", askAt: ASK.at_ms }, 30)).toBe(
      cleared,
    );
  });

  it("parses only the carried shape", () => {
    expect(asPermissionAsk(JSON.parse(JSON.stringify(ASK)))).toEqual(ASK);
    expect(asPermissionAsk({ ...ASK, preview: { ...ASK.preview, kind: "html" } })).toBeNull();
    expect(asPermissionAsk({ ...ASK, choices: [{ id: "x" }] })).toBeNull();
    expect(asPermissionAsk(null)).toBeNull();
  });

  it("writes the app's own keys for each choice, never the event's", () => {
    const carried = (choices: unknown[]) => asPermissionAsk({ ...ASK, choices })?.choices;
    const allow = { id: "allow-once", label: "Allow once", keys: "1" };
    expect(carried([allow, { id: "allow-suggested", label: "x", keys: "2" }])).toEqual([
      allow,
      { id: "allow-suggested", label: "x", keys: "2" },
    ]);
    expect(carried([{ ...allow, keys: "rm -rf ~\r" }]), "keys the table doesn't give").toEqual([]);
    expect(carried([{ id: "run", label: "Run", keys: "1" }]), "an id it doesn't know").toEqual([]);
    expect(carried([{ id: "toString", label: "x", keys: "1" }]), "not an own key").toEqual([]);
  });

  it("keeps a whole-file write and a replace-all edit's count", () => {
    const preview = { ...ASK.preview, kind: "diff", path: "/a" };
    expect(
      asPermissionAsk({ ...ASK, preview: { ...preview, whole_file: true } })?.preview,
    ).toMatchObject({ whole_file: true });
    expect(
      asPermissionAsk({ ...ASK, preview: { ...preview, replace_all: true, matches: 4 } })?.preview,
    ).toMatchObject({ replace_all: true, matches: 4 });
    expect(
      asPermissionAsk({ ...ASK, preview: { ...preview, replace_all: true, matches: -1 } })?.preview,
    ).not.toHaveProperty("matches");
  });
});
