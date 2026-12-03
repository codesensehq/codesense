// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { foldSummary, foldSystemRuns } from "./fold-system-rows";

type Row = { kind: "system" | "chat"; text: string };
const sys = (text: string): Row => ({ kind: "system", text });
const chat = (text: string): Row => ({ kind: "chat", text });
const joined = (name: string) => sys(`Session ${name} joined.`);
const left = (name: string) => sys(`Session ${name} left.`);

describe("foldSystemRuns", () => {
  it("folds a run of join and leave rows into one item", () => {
    const items = foldSystemRuns([joined("Scout"), joined("Quill"), left("Ada")]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "fold", summary: "Scout and Quill joined · Ada left" });
  });

  it("a message between runs breaks the fold", () => {
    const items = foldSystemRuns([joined("A"), joined("B"), chat("hi"), joined("C"), joined("D")]);
    expect(items.map((i) => i.kind)).toEqual(["fold", "row", "fold"]);
  });

  it("another system row breaks the run and stays a row", () => {
    const items = foldSystemRuns([joined("A"), sys("Chat started."), joined("B")]);
    expect(items.map((i) => i.kind)).toEqual(["row", "row", "row"]);
  });

  it("keeps a lone join as a row with its index", () => {
    const items = foldSystemRuns([chat("hi"), joined("A")]);
    expect(items[1]).toMatchObject({ kind: "row", index: 1 });
  });

  it("returns nothing for no messages", () => {
    expect(foldSystemRuns([])).toEqual([]);
  });
});

describe("foldSummary", () => {
  it("lists up to three names and then counts the rest", () => {
    expect(foldSummary([joined("A")])).toBe("A joined");
    expect(foldSummary([joined("A"), joined("B"), joined("C")])).toBe("A, B and C joined");
    expect(foldSummary(["A", "B", "C", "D", "E"].map(joined))).toBe("A, B and 3 more joined");
  });

  it("names the people who left separately", () => {
    expect(foldSummary([left("Ada"), left("Bo")])).toBe("Ada and Bo left");
  });
});
