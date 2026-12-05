// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import {
  movePageHistory,
  pageHistoryState,
  pushPageHistory,
  resetPageHistoryForTests,
  stepPageHistory,
  forgetPageHistory,
} from "./tile-page-history";

const A = "doc:acme:docs/a.html";
const B = "doc:acme:docs/b.html";
const C = "doc:acme:docs/c.html";

beforeEach(resetPageHistoryForTests);

describe("a tab's page history", () => {
  it("starts with nothing to go back or forward to", () => {
    expect(pageHistoryState(A)).toEqual({ canBack: false, canForward: false });
  });

  it("pushes the page left and the page reached, so back is on and forward off", () => {
    pushPageHistory(A, "/a.html", "/b.html");
    expect(pageHistoryState(A)).toEqual({ canBack: true, canForward: false });
  });

  it("steps back to the page before and forward again", () => {
    pushPageHistory(A, "/a.html", "/b.html");
    pushPageHistory(A, "/b.html", "/c.html");
    expect(stepPageHistory(A, -1)).toBe("/b.html");
    expect(pageHistoryState(A)).toEqual({ canBack: true, canForward: true });
    expect(stepPageHistory(A, -1)).toBe("/a.html");
    expect(pageHistoryState(A)).toEqual({ canBack: false, canForward: true });
    expect(stepPageHistory(A, -1)).toBeNull();
    expect(stepPageHistory(A, 1)).toBe("/b.html");
  });

  it("drops the pages ahead when a new page is pushed from the middle", () => {
    pushPageHistory(A, "/a.html", "/b.html");
    pushPageHistory(A, "/b.html", "/c.html");
    stepPageHistory(A, -1);
    pushPageHistory(A, "/b.html", "/d.html");
    expect(pageHistoryState(A)).toEqual({ canBack: true, canForward: false });
    expect(stepPageHistory(A, -1)).toBe("/b.html");
  });

  it("moves with the tab when its key changes, leaving nothing under the old key", () => {
    pushPageHistory(A, "/a.html", "/b.html");
    movePageHistory(A, B);
    expect(pageHistoryState(B)).toEqual({ canBack: true, canForward: false });
    expect(pageHistoryState(A)).toEqual({ canBack: false, canForward: false });
    expect(stepPageHistory(B, -1)).toBe("/a.html");
  });

  it("is forgotten when the tab closes, and another tab keeps its own", () => {
    pushPageHistory(A, "/a.html", "/b.html");
    pushPageHistory(C, "/a.html", "/c.html");
    forgetPageHistory(A);
    expect(pageHistoryState(A).canBack).toBe(false);
    expect(pageHistoryState(C).canBack).toBe(true);
  });
});
