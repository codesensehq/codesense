// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { storySummary, stripComments } from "./story-summary";

const STORY = `---
type: story
status: in-progress
title: Narrow and short forms
---

# DEMO-63: Narrow and short forms

<!-- a note -->

## Purpose

Give every tile a small form,
so it stays readable.

A second paragraph.

## Tasks / Subtasks

- [x] 1. Failing tests first (AC: 1)
  - [x] 1.1 Kit tests (AC: 4)
  - [ ] 1.2 Component tests per kind (AC: 1, 2)
- [ ] 2. The forms (AC: 1)

## Dev Notes
`;

describe("storySummary", () => {
  it("reads the title and stage from the front matter", () => {
    const s = storySummary(STORY);
    expect(s.title).toBe("Narrow and short forms");
    expect(s.stage).toBe("in-progress");
  });

  it("reads the Purpose section, without comments, as one paragraph per block", () => {
    expect(storySummary(STORY).purpose).toBe(
      "Give every tile a small form, so it stays readable.\n\nA second paragraph.",
    );
  });

  it("takes the next step from the first unticked task, without its AC list", () => {
    expect(storySummary(STORY).nextStep).toBe("1.2 Component tests per kind");
  });

  it("falls back to the first heading for the title, and has no stage, purpose or step without them", () => {
    expect(storySummary("# DEMO-9: A bare story\n\nBody.")).toEqual({
      title: "DEMO-9: A bare story",
      stage: null,
      purpose: null,
      nextStep: null,
      tasks: [],
    });
  });

  it("reads every task with its tick and depth, without its AC list", () => {
    expect(storySummary(STORY).tasks).toEqual([
      { text: "1. Failing tests first", done: true, depth: 0 },
      { text: "1.1 Kit tests", done: true, depth: 1 },
      { text: "1.2 Component tests per kind", done: false, depth: 1 },
      { text: "2. The forms", done: false, depth: 0 },
    ]);
  });

  it("has no next step when every task is ticked", () => {
    expect(storySummary("## Tasks / Subtasks\n\n- [x] 1. Done\n").nextStep).toBeNull();
  });
});

describe("stripComments", () => {
  it("leaves no <!-- behind from nested or unclosed comments", () => {
    expect(stripComments("<!-<!--x-->-- y")).toBe("");
    expect(stripComments("a <!-- b")).toBe("a ");
    expect(stripComments("a <!-- b --> c <!-- d --> e")).toBe("a  c  e");
    expect(stripComments("no comments")).toBe("no comments");
  });
});
