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
const NONE = { kind: "none", lines: [], moreLines: 0, path: null, cut: false, allowOffered: false };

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
      allowOffered: false,
    });
  });

  it("cuts a command of more than 4 lines and offers only Open its CLI", () => {
    const peek = permissionPeek(command("a\nb\nc\nd\ne"));
    expect(peek).toMatchObject({ lines: ["a", "b", "c", "d"], cut: true, allowOffered: false });
  });

  it("treats a command the route cut as cut", () => {
    expect(permissionPeek(command("ls", true))).toMatchObject({ cut: true, allowOffered: false });
  });
});
