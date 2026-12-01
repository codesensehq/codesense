// SPDX-License-Identifier: MIT
// The peek rule's table: what a permission card shows before Allow, and whether it may offer Allow at
// all, over the asks the hook route emits for the Claude Code fixtures.
import { describe, expect, it } from "vitest";

import { permissionPeek } from "./chat-core";
import asks from "./fixtures/permission-asks.json";

const bash = asks.bash;
const edit = asks.edit;
const command = (text: string, cut = false) => ({
  ...bash,
  preview: { kind: "command", text, cut, lines: text.split("\n").length },
});
const diff = (n: number, cut = false) => {
  const all = Array.from({ length: n }, (_, i) => `+line ${i + 1}`);
  return { ...edit, preview: { ...edit.preview, text: all.join("\n"), cut, lines: n } };
};
const NONE = {
  kind: "none",
  lines: [],
  moreLines: 0,
  path: null,
  cut: false,
  cutBy: null,
  allowOffered: false,
};

describe("permissionPeek", () => {
  it.each([
    [
      "a Bash ask shows its command",
      bash,
      {
        kind: "command",
        lines: ["touch created.txt"],
        moreLines: 0,
        path: null,
        cut: false,
        cutBy: null,
        allowOffered: true,
      },
    ],
    [
      "an Edit ask shows its diff and whole path",
      edit,
      {
        kind: "diff",
        lines: ["-hello", "+goodbye"],
        moreLines: 0,
        path: "/tmp/claude-hook-capture/notes.txt",
        cut: false,
        cutBy: null,
        allowOffered: true,
      },
    ],
    ["no payload offers only Open its CLI", null, NONE],
    ["a Codex ask offers only Open its CLI", { ...bash, runtime: "codex" }, NONE],
    ["an ask with no derived menu offers only Open its CLI", { ...bash, choices: [] }, NONE],
    [
      "a tool with no preview never offers Allow",
      { ...bash, tool: "WebFetch", preview: { kind: "none", text: "", cut: false, lines: 0 } },
      NONE,
    ],
  ])("%s", (_name, ask, peek) => {
    expect(permissionPeek(ask)).toEqual(peek);
  });

  it("never offers Allow on a path alone", () => {
    const pathOnly = { ...edit, preview: { ...edit.preview, text: "", lines: 0 } };
    expect(permissionPeek(pathOnly).allowOffered).toBe(false);
  });

  it("shows the first 6 diff lines, then how many more, with the path whole", () => {
    const peek = permissionPeek({
      ...diff(44),
      preview: { ...diff(44).preview, path: `/${"deep/".repeat(60)}mockups.html` },
    });
    expect(peek.lines).toEqual(["+line 1", "+line 2", "+line 3", "+line 4", "+line 5", "+line 6"]);
    expect(peek.moreLines).toBe(38);
    expect(peek.path).toBe(`/${"deep/".repeat(60)}mockups.html`);
    expect(peek.allowOffered).toBe(true);
  });

  it("counts a diff cut to the carried bound from its whole length, still with Allow", () => {
    const cut = { ...diff(80, true), preview: { ...diff(80, true).preview, lines: 401 } };
    expect(permissionPeek(cut)).toMatchObject({ moreLines: 395, cut: true, allowOffered: true });
  });

  it("shows a command of up to 4 lines and 400 characters whole, with Allow", () => {
    const text = ["a".repeat(100), "b".repeat(100), "c".repeat(100), "d".repeat(97)].join("\n");
    expect(text.length).toBe(400);
    expect(permissionPeek(command(text))).toMatchObject({
      lines: text.split("\n"),
      cut: false,
      allowOffered: true,
    });
  });

  it("cuts a command past 400 characters and offers only Open its CLI", () => {
    const peek = permissionPeek(command("x".repeat(401)));
    expect(peek).toMatchObject({
      kind: "command",
      lines: ["x".repeat(400)],
      cut: true,
      cutBy: "chars",
      allowOffered: false,
    });
  });

  it("cuts a command of more than 4 lines and offers only Open its CLI", () => {
    const peek = permissionPeek(command("a\nb\nc\nd\ne"));
    expect(peek).toMatchObject({
      lines: ["a", "b", "c", "d"],
      cut: true,
      cutBy: "lines",
      allowOffered: false,
    });
  });

  it("treats a command the route cut as cut at its characters", () => {
    expect(permissionPeek(command("ls", true))).toMatchObject({
      cut: true,
      cutBy: "chars",
      allowOffered: false,
    });
  });

  // Each class of character that can make a peek say other than what runs: shown escaped, and
  // the ask answered only in its CLI.
  it.each([
    ["a bidi override", "echo safe\u202e", "echo safe[U+202E]"],
    ["a bidi isolate", "echo \u2066x\u2069", "echo [U+2066]x[U+2069]"],
    ["an Arabic letter mark", "echo a\u061cb", "echo a[U+061C]b"],
    ["a zero-width space", "rm a\u200bb", "rm a[U+200B]b"],
    ["a zero-width joiner", "rm a\u200db", "rm a[U+200D]b"],
    ["a word joiner", "rm a\u2060b", "rm a[U+2060]b"],
    ["a byte-order mark", "\ufeffls", "[U+FEFF]ls"],
    ["a C0 control", "ls\u0007", "ls[U+0007]"],
    ["an escape", "ls \u001b[2K", "ls [U+001B][2K"],
    ["a delete", "ls\u007f", "ls[U+007F]"],
    ["a C1 control", "ls\u009b2K", "ls[U+009B]2K"],
  ])("escapes %s and offers only Open its CLI", (_name, text, shown) => {
    expect(permissionPeek(command(text))).toEqual({
      kind: "command",
      lines: [shown],
      moreLines: 0,
      path: null,
      cut: true,
      cutBy: "hidden",
      allowOffered: false,
    });
  });

  it.each([
    ["a carriage return", "a\rb", ["a[U+000D]", "b"]],
    ["a CRLF", "a\r\nb", ["a[U+000D]", "b"]],
    ["a line separator", "a\u2028b", ["a[U+2028]", "b"]],
    ["a paragraph separator", "a\u2029b", ["a[U+2029]", "b"]],
  ])("counts %s as a line break, shown escaped", (_name, text, lines) => {
    expect(permissionPeek(command(text))).toMatchObject({
      lines,
      cut: true,
      cutBy: "hidden",
      allowOffered: false,
    });
  });

  it("cuts a command past 4 lines counting every kind of break", () => {
    expect(permissionPeek(command("a\rb\u2028c\u2029d\ne")).lines).toHaveLength(4);
  });

  it("keeps tabs and newlines as they are", () => {
    expect(permissionPeek(command("a\tb\nc"))).toMatchObject({
      lines: ["a\tb", "c"],
      cutBy: null,
      allowOffered: true,
    });
  });

  it("escapes hidden characters in a diff and its path, with no Allow", () => {
    const peek = permissionPeek({
      ...edit,
      preview: { ...edit.preview, text: "+x\u200by", path: "/tmp/a\u202egnp.js" },
    });
    expect(peek).toMatchObject({
      lines: ["+x[U+200B]y"],
      path: "/tmp/a[U+202E]gnp.js",
      cut: true,
      cutBy: "hidden",
      allowOffered: false,
    });
  });
});
