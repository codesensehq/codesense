// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { activeMention, applyMention, mentionOptions } from "./mention-options";

const sources = {
  roles: [
    { id: "coordinator", name: "Coordinator" },
    { id: "qa", name: "QA lead" },
  ],
  sessions: [
    { handle: "s-1", name: "coordinator" },
    { handle: "s-2", name: "dev" },
  ],
};

describe("mentionOptions", () => {
  it("lists the roles first, then the sessions", () => {
    expect(mentionOptions("", sources).map((o) => o.label)).toEqual([
      "Coordinator",
      "QA lead",
      "coordinator (session)",
      "dev",
    ]);
  });

  it("writes @session: for a session a role shares its name with", () => {
    const clash = mentionOptions("coord", sources).find((o) => o.kind === "session");
    expect(clash?.insert).toBe("session:coordinator");
    expect(mentionOptions("dev", sources)).toEqual([
      { kind: "session", label: "dev", insert: "dev", detail: "session" },
    ]);
  });

  it("narrows by what was typed after the @", () => {
    expect(mentionOptions("qa", sources).map((o) => o.label)).toEqual(["QA lead"]);
  });
});

describe("activeMention", () => {
  it("finds the @word at the caret", () => {
    expect(activeMention("hello @coo", 10)).toEqual({ start: 6, query: "coo" });
    expect(activeMention("@", 1)).toEqual({ start: 0, query: "" });
  });

  it("ignores an @ inside a word", () => {
    expect(activeMention("mail me@dev", 11)).toBeNull();
  });

  it("is over once the line breaks", () => {
    expect(activeMention("@dev\nnext", 9)).toBeNull();
  });
});

describe("applyMention", () => {
  it("replaces the word typed with the choice and a space", () => {
    const [role] = mentionOptions("", sources);
    expect(applyMention("hi @co there", 6, 3, role)).toEqual({
      text: "hi @Coordinator  there",
      caret: 16,
    });
  });
});
