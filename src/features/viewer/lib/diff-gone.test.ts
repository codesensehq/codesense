// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import type { WorktreeRow } from "@/tauri/commands";

import {
  diffTileState,
  mergedPrOf,
  rememberDiffStory,
  rememberedDiffStory,
  resetDiffStoriesForTests,
} from "./diff-gone";

const story = (path: string) => ({ kind: "story", path, storyId: "418" }) as unknown as WorktreeRow;
const context = (id: string) =>
  ({ kind: "context", id, name: "418-ctx" }) as unknown as WorktreeRow;

describe("diffTileState", () => {
  const worktree = { kind: "source" as const, id: "feat-pins" };

  it("is loading until the roster is read, and stays so after a failed read", () => {
    expect(diffTileState({ roster: null, rosterError: null, rowFound: false, worktree })).toBe(
      "loading",
    );
    expect(diffTileState({ roster: [], rosterError: "boom", rowFound: false, worktree })).toBe(
      "loading",
    );
  });

  it("is shown when the story lists the worktree", () => {
    expect(diffTileState({ roster: [], rosterError: null, rowFound: true, worktree })).toBe(
      "shown",
    );
  });

  it("is gone when the read roster has no worktree of that id", () => {
    expect(
      diffTileState({ roster: [story("/w/other")], rosterError: null, rowFound: false, worktree }),
    ).toBe("gone");
    expect(
      diffTileState({
        roster: [context("ctx-1")],
        rosterError: null,
        rowFound: false,
        worktree: { kind: "context", id: "ctx-2" },
      }),
    ).toBe("gone");
  });

  it("is foreign when the worktree still exists but isn't one of the story's", () => {
    expect(
      diffTileState({
        roster: [story("/w/feat-pins")],
        rosterError: null,
        rowFound: false,
        worktree,
      }),
    ).toBe("foreign");
  });
});

describe("the remembered story of a diff tile", () => {
  beforeEach(() => resetDiffStoriesForTests());

  it("keeps each diff worktree's story, so a gone worktree still names it", () => {
    expect(rememberedDiffStory({ kind: "source", id: "feat-pins" })).toBeNull();
    rememberDiffStory({ kind: "source", id: "feat-pins" }, "418");
    expect(rememberedDiffStory({ kind: "source", id: "feat-pins" })).toBe("418");
    expect(rememberedDiffStory({ kind: "context", id: "feat-pins" })).toBeNull();
  });

  it("survives a reload through local storage", () => {
    rememberDiffStory({ kind: "context", id: "ctx-1" }, "431");
    resetDiffStoriesForTests({ keepStorage: true });
    expect(rememberedDiffStory({ kind: "context", id: "ctx-1" })).toBe("431");
  });

  it("keeps at most 200 worktrees, dropping the oldest", () => {
    for (let i = 0; i < 205; i++) rememberDiffStory({ kind: "source", id: `w${i}` }, `s${i}`);
    expect(rememberedDiffStory({ kind: "source", id: "w0" })).toBeNull();
    expect(rememberedDiffStory({ kind: "source", id: "w204" })).toBe("s204");
  });
});

describe("mergedPrOf", () => {
  it("reads a merged story's newest PR number and link", () => {
    const reply = {
      stories: {
        "418": { mergedAt: 9, prs: [{ number: 553, url: "https://github.com/acme/app/pull/553" }] },
      },
    };
    expect(mergedPrOf(reply, "418")).toEqual({
      number: 553,
      url: "https://github.com/acme/app/pull/553",
    });
  });

  it("has no link for a PR without one, and nothing for no PR or a story that didn't merge", () => {
    expect(
      mergedPrOf({ stories: { "418": { mergedAt: 9, prs: [{ number: 553 }] } } }, "418"),
    ).toEqual({
      number: 553,
      url: null,
    });
    expect(mergedPrOf({ stories: { "418": { mergedAt: 9, prs: [] } } }, "418")).toBeNull();
    expect(mergedPrOf({ stories: { "418": { prs: [{ number: 553 }] } } }, "418")).toBeNull();
    expect(mergedPrOf(null, "418")).toBeNull();
  });

  it("refuses a link that isn't https", () => {
    const reply = {
      stories: { "418": { mergedAt: 9, prs: [{ number: 5, url: "javascript:alert(1)" }] } },
    };
    expect(mergedPrOf(reply, "418")).toEqual({ number: 5, url: null });
  });
});
