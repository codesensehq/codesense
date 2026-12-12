// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { StoryWorktreeRow } from "@/features/git-sync/lib/use-story-worktrees";
import type { LeadDiff } from "@/features/git-sync/lib/types";

import { storyLead } from "./story-workspace";
import { handleOf, sampleDayRows } from "./story-workspace.test-util";
import {
  crumbsOf,
  diffFace,
  diffState,
  foldCrumbs,
  leadChain,
  mergedLine,
  needsChipText,
  mergedFacts,
  spanText,
  storyNeeds,
  siblingIds,
  storyPr,
} from "./workspace-header-model";

const row = (over: Partial<StoryWorktreeRow>): StoryWorktreeRow => ({
  key: "context:wt-431",
  kind: "context",
  branch: "ctx/431",
  path: "/ctx/431",
  machine: null,
  state: null,
  count: 0,
  error: null,
  ...over,
});

const lead = (branches: Partial<LeadDiff["branches"][number]>[]): LeadDiff => ({
  workItem: "wi",
  lead: null,
  branches: branches.map((b) => ({
    worktree: "w",
    branch: "b",
    story: "",
    own: false,
    deleted: false,
    error: null,
    files: [],
    ...b,
  })),
});

describe("leadChain", () => {
  it("names who launched the story lead, root first", () => {
    const rows = sampleDayRows();
    rows.unshift({
      ...rows[0],
      handle: handleOf("foreman"),
      displayName: "Foreman",
      story: undefined,
    });
    const sprint = rows.find((r) => r.handle === handleOf("sprint-3"))!;
    sprint.launchedBy = handleOf("foreman");
    expect(leadChain(storyLead("431", rows), rows)).toEqual(["Foreman", "Sprint 3 lead"]);
  });

  it("stops at a launcher no row lists, and at a loop", () => {
    const rows = sampleDayRows();
    expect(leadChain(storyLead("431", rows), rows)).toEqual(["Sprint 3 lead"]);
    const sprint = rows.find((r) => r.handle === handleOf("sprint-3"))!;
    sprint.launchedBy = handleOf("story-431");
    expect(leadChain(storyLead("431", rows), rows)).toEqual(["431 story lead", "Sprint 3 lead"]);
  });
});

describe("the needs chip", () => {
  // The 14:02 set as the topic serves it: two Inbox cards, a permission ask and a capped agent.
  const set = [
    {
      id: "inbox:acme/delivery/9101",
      kind: "merge",
      session: "tab-story-418",
      summary: "merge #1291?",
    },
    {
      id: "inbox:acme/delivery/9102",
      kind: "question",
      session: "tab-story-431",
      question: "pins per window or per group?",
    },
    { id: "agent:tab-design:permission", kind: "permission", session: "tab-design" },
    { id: "agent:tab-architect:capped", kind: "capped", session: "tab-architect" },
  ];

  it("narrows the set to the story's sessions", () => {
    expect(storyNeeds(set, sampleDayRows(), "431").map((i) => i.id)).toEqual([
      "inbox:acme/delivery/9102",
      "agent:tab-design:permission",
      "agent:tab-architect:capped",
    ]);
    expect(storyNeeds(set, sampleDayRows(), "418").map((i) => i.id)).toEqual([
      "inbox:acme/delivery/9101",
    ]);
    expect(storyNeeds(set, sampleDayRows(), "434")).toEqual([]);
  });

  it("reads ‹N› ‹kind›: ‹summary›, and nothing with none waiting", () => {
    expect(needsChipText(storyNeeds(set, sampleDayRows(), "431"))).toBe(
      "3 question: pins per window or per group?",
    );
    expect(needsChipText(storyNeeds(set, sampleDayRows(), "418"))).toBe("1 merge: merge #1291?");
    expect(needsChipText([])).toBeNull();
  });
});

describe("the Diff button", () => {
  const cases: [string, Parameters<typeof diffState>[0], string, boolean][] = [
    [
      "(a) changes",
      { rows: [row({ count: 12 })], merged: false, storyId: "431" },
      "Diff · 12",
      true,
    ],
    [
      "(b) a clean worktree",
      { rows: [row({ count: 0 })], merged: false, storyId: "431" },
      "Diff",
      false,
    ],
    [
      "(c) only the lead's worktree",
      { rows: [], merged: false, storyId: "431", lead: lead([{ own: true, story: "sprint-3" }]) },
      "Diff",
      false,
    ],
    [
      "(d) merged",
      { rows: [row({ count: 3 })], merged: true, storyId: "431" },
      "Diff · merged",
      true,
    ],
    ["(e) no worktree", { rows: [], merged: false, storyId: "431" }, "No worktree yet", false],
  ];
  it.each(cases)("%s", (_name, input, label, live) => {
    const face = diffFace(diffState(input));
    expect(face.label).toBe(label);
    expect(face.live).toBe(live);
    expect(face.tip).not.toBe("");
  });

  it("opens the story's context worktree diff", () => {
    expect(diffState({ rows: [row({ count: 2 })], merged: false, storyId: "431" })).toEqual({
      state: "changes",
      count: 2,
      worktree: "diff:context:wt-431",
    });
  });

  const source = row({ key: "source:/src/wt-431", kind: "source", path: "/src/wt-431" });
  const machine = row({
    key: "machine:ws-remote-431",
    kind: "source",
    path: "/home/u/wt-431",
    machine: { id: "m1", label: "Builder" },
  });
  const opens: [string, StoryWorktreeRow[], string][] = [
    ["a source worktree's changes", [source], "diff:source:wt-431"],
    ["a machine's changes", [{ ...machine, count: 4 }], "diff:source:ws-remote-431"],
    [
      "a changed source row beside an unchanged context row",
      [row({ count: 0 }), { ...source, count: 5 }],
      "diff:source:wt-431",
    ],
    [
      "a changed context row before a changed source row",
      [{ ...source, count: 5 }, row({ count: 1 })],
      "diff:context:wt-431",
    ],
  ];
  it.each(opens)("opens %s", (_name, rows, key) => {
    const changed = rows.map((r) => (r === source ? { ...r, count: 3 } : r));
    const diff = diffState({ rows: changed, merged: false, storyId: "431" });
    expect(diff).toMatchObject({ state: "changes", worktree: key });
    expect(diffFace(diff).live).toBe(true);
  });

  it("does not read live for a machine row it can't count", () => {
    const offline = { ...machine, state: "Offline", count: undefined };
    expect(diffState({ rows: [offline], merged: false, storyId: "431" }).state).toBe("clean");
  });

  it("reads merged but dimmed once the story's worktrees are gone", () => {
    const face = diffFace(diffState({ rows: [], merged: true, storyId: "431" }));
    expect(face).toMatchObject({ label: "Diff · merged", live: false });
  });

  it("is no worktree when the lead's diff has a branch for the story", () => {
    const withStory = lead([{ own: true }, { story: "431" }]);
    expect(diffState({ rows: [], merged: false, storyId: "431", lead: withStory }).state).toBe(
      "none",
    );
  });
});

describe("the merged line", () => {
  it("leaves out each part it does not know", () => {
    expect(mergedLine({ pr: 12, duration: "3d", cost: 45.4 })).toBe(
      "Merged in #12 after 3d, $45.40",
    );
    expect(mergedLine({ pr: 12 })).toBe("Merged in #12");
    expect(mergedLine({})).toBe("Merged");
  });

  it("reads the span from the story's first activity to its merge, its cost and newest PR", () => {
    const reply = {
      stories: {
        "431": {
          // Seat walls summed over concurrent seats overcount: the span ignores wallMs.
          totals: { wallMs: 9 * 86_400_000, costUsd: 45.4 },
          firstActivityAt: 1_000_000,
          mergedAt: 1_000_000 + 3 * 86_400_000,
          prs: [
            { number: 553, merged: 1 },
            { number: 540, merged: 0 },
          ],
        },
        "418": { pending: true },
      },
    };
    expect(mergedFacts(reply, "431")).toEqual({ spanMs: 259_200_000, costUsd: 45.4, pr: 553 });
    expect(mergedFacts(reply, "418")).toEqual({ spanMs: null, costUsd: null, pr: null });
    expect(mergedFacts(null, "431")).toEqual({ spanMs: null, costUsd: null, pr: null });
    expect(mergedFacts({ stories: { "431": { totals: { costUsd: null } } } }, "431").costUsd).toBe(
      null,
    );
  });

  it("has no span without both times, or when the merge is not after the first activity", () => {
    const span = (story: Record<string, unknown>) =>
      mergedFacts({ stories: { "431": story } }, "431").spanMs;
    expect(span({ firstActivityAt: 1_000, mergedAt: null, mergedAtReason: "no merged PR" })).toBe(
      null,
    );
    expect(span({ firstActivityAt: null, mergedAt: 5_000 })).toBe(null);
    expect(span({ firstActivityAt: 5_000, mergedAt: 5_000 })).toBe(null);
    expect(span({ firstActivityAt: 9_000, mergedAt: 5_000 })).toBe(null);
  });

  it('leaves "after …" out of the merged line when the span is unknown', () => {
    const facts = mergedFacts(
      { stories: { "431": { firstActivityAt: 5_000, mergedAt: 5_000, prs: [{ number: 553 }] } } },
      "431",
    );
    expect(
      mergedLine({
        pr: facts.pr,
        duration: facts.spanMs === null ? null : spanText(facts.spanMs),
      }),
    ).toBe("Merged in #553");
  });

  it("reads a span in days, hours or minutes", () => {
    expect(spanText(3 * 86_400_000)).toBe("3d");
    expect(spanText(5 * 3_600_000)).toBe("5h");
    expect(spanText(40 * 60_000)).toBe("40m");
    expect(spanText(0)).toBe("1m");
  });

  it("reads the PR from the front matter", () => {
    expect(storyPr('---\npr: "#553"\n---')).toBe(553);
    expect(storyPr("---\npr: https://github.com/o/r/pull/7\n---")).toBe(7);
    expect(storyPr("---\ntitle: x\n---\npr: 9")).toBeNull();
  });
});

describe("the breadcrumb", () => {
  const parents = { pay: "co", card: "pay", tax: "pay", other: "co" };
  const known = new Set(["co", "pay", "card", "tax", "other", "solo"]);
  const name = (id: string) => id.toUpperCase();

  it("reads top-level first and ends with the workspace itself", () => {
    expect(crumbsOf(parents, "card", known, name).map((c) => c.name)).toEqual([
      "CO",
      "PAY",
      "CARD",
    ]);
  });

  it("is empty for a top-level workspace without children, its name alone with them", () => {
    expect(crumbsOf(parents, "solo", known, name)).toEqual([]);
    expect(crumbsOf(parents, "co", known, name)).toEqual([{ id: "co", name: "CO" }]);
  });

  it("ends the chain at a parent the list doesn't hold", () => {
    const some = new Set(["pay", "card"]);
    expect(crumbsOf(parents, "card", some, name).map((c) => c.id)).toEqual(["pay", "card"]);
  });

  it("folds the middle crumbs, and nothing when there is none", () => {
    const crumbs = crumbsOf(parents, "card", known, name);
    const folded = foldCrumbs(crumbs);
    expect(folded.head.map((c) => c.id)).toEqual(["co"]);
    expect(folded.hidden.map((c) => c.id)).toEqual(["pay"]);
    expect(folded.tail.map((c) => c.id)).toEqual(["card"]);
    expect(foldCrumbs(crumbs.slice(1)).hidden).toEqual([]);
  });

  it("lists the parent's other children, the workspace came from first", () => {
    expect(siblingIds(parents, "card", known).ids).toEqual(["tax"]);
    expect(siblingIds(parents, "pay", known).ids).toEqual(["other"]);
    expect(siblingIds(parents, "pay", known, "other")).toEqual({ ids: ["other"], back: "other" });
  });

  it("lists its own children at the top level", () => {
    expect(siblingIds(parents, "co", known).ids).toEqual(["pay", "other"]);
  });

  it("puts back first even when it is no sibling, and never lists the current one", () => {
    expect(siblingIds(parents, "card", known, "solo")).toEqual({
      ids: ["solo", "tax"],
      back: "solo",
    });
    expect(siblingIds(parents, "card", known, "card").back).toBeNull();
    expect(siblingIds(parents, "card", known, "gone").back).toBeNull();
  });
});
