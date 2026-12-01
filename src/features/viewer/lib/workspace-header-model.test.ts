// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { StoryWorktreeRow } from "@/features/git-sync/lib/use-story-worktrees";
import type { LeadDiff } from "@/features/git-sync/lib/types";

import { storyLead } from "./story-workspace";
import { handleOf, sampleDayRows } from "./story-workspace.test-util";
import {
  diffFace,
  diffState,
  leadChain,
  mergedLine,
  needsChipText,
  storyNeeds,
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

  it("reads the PR from the front matter", () => {
    expect(storyPr('---\npr: "#553"\n---')).toBe(553);
    expect(storyPr("---\npr: https://github.com/o/r/pull/7\n---")).toBe(7);
    expect(storyPr("---\ntitle: x\n---\npr: 9")).toBeNull();
  });
});
