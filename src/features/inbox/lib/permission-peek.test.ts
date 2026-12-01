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

  it("shows the first 6 diff lines, then how many more, with the path whole and no Allow", () => {
    const peek = permissionPeek({
      ...diff(44),
      preview: { ...diff(44).preview, path: `/${"deep/".repeat(60)}mockups.html` },
    });
    expect(peek.lines).toEqual(["+line 1", "+line 2", "+line 3", "+line 4", "+line 5", "+line 6"]);
    expect(peek.moreLines).toBe(38);
    expect(peek.path).toBe(`/${"deep/".repeat(60)}mockups.html`);
    expect(peek.allowOffered).toBe(false);
  });

  it("offers Allow on a diff only when it shows whole", () => {
    expect(permissionPeek(diff(6))).toMatchObject({ moreLines: 0, cut: false, allowOffered: true });
    expect(permissionPeek(diff(7))).toMatchObject({ moreLines: 1, allowOffered: false });
  });

  it("counts a diff cut to the carried bound from its whole length, with no Allow", () => {
    const cut = { ...diff(80, true), preview: { ...diff(80, true).preview, lines: 401 } };
    expect(permissionPeek(cut)).toMatchObject({ moreLines: 395, cut: true, allowOffered: false });
    const short = { ...diff(3, true), preview: { ...diff(3, true).preview, lines: 3 } };
    expect(permissionPeek(short)).toMatchObject({ moreLines: 0, cut: true, allowOffered: false });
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
    ["a soft hyphen", "rm -rf /tm\u00adp", "rm -rf /tm[U+00AD]p"],
    ["a variation selector", "cat a\ufe0fb", "cat a[U+FE0F]b"],
    ["a supplementary variation selector", "cat a\u{e0100}b", "cat a[U+E0100]b"],
    ["a tag character", "echo hi\u{e0041}\u{e007f}", "echo hi[U+E0041][U+E007F]"],
    ["a Hangul filler", "rm \u3164 x", "rm [U+3164] x"],
    ["a halfwidth Hangul filler", "rm \uffa0 x", "rm [U+FFA0] x"],
    ["a private-use character", "echo \ue000", "echo [U+E000]"],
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

  it.each([
    ["Latin with accents", "echo caf\u00e9 na\u00efve \u00c6r\u00f8"],
    ["Greek and Cyrillic", "echo \u03b1\u03b2\u03b3 \u041f\u0440\u0438"],
    ["CJK and Hangul", "echo \u6f22\u5b57 \u304b\u306a \ud55c\uad6d"],
    ["Arabic and Hebrew", "echo \u0645\u0631\u062d\u0628\u0627 \u05e9\u05dc\u05d5\u05dd"],
    ["Devanagari", "echo \u0928\u092e\u0938\u094d\u0924\u0947"],
    ["an emoji", "echo \u{1f680} \u{1f44d}"],
    ["a flag", "echo \u{1f1f3}\u{1f1f4}"],
    ["symbols and box drawing", "echo \u2211 \u2264 \u2192 \u250c\u2500\u2510"],
    ["a no-break space", "echo a\u00a0b"],
  ])("leaves ordinary text alone: %s", (_name, text) => {
    expect(permissionPeek(command(text))).toMatchObject({
      lines: [text],
      cutBy: null,
      allowOffered: true,
    });
  });

  it("escapes an emoji's variation selector and joiner, offering only Open its CLI", () => {
    expect(permissionPeek(command("echo \u2764\ufe0f \u{1f468}\u200d\u{1f467}"))).toMatchObject({
      lines: ["echo \u2764[U+FE0F] \u{1f468}[U+200D]\u{1f467}"],
      cutBy: "hidden",
      allowOffered: false,
    });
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
