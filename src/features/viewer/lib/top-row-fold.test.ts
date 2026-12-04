// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { foldToFit } from "./top-row-fold";

const fit = (widths: (number | null)[], active: number, room: number) =>
  foldToFit({ widths, active, room, gap: 2, foldWidth: 40 });

describe("foldToFit", () => {
  it("shows every pill when they all fit", () => {
    // 3 × 100 + 2 gaps = 304.
    expect(fit([100, 100, 100], 0, 304)).toEqual([0, 1, 2]);
  });

  it("shows every pill until each one is measured", () => {
    expect(fit([100, null, 100], 0, 50)).toEqual([0, 1, 2]);
  });

  it("folds the last pills first, before any pill would clip", () => {
    // Active 0 (100) + fold (40) + gap = 142; the next pill takes 102 more: 244.
    expect(fit([100, 100, 100, 100], 0, 250)).toEqual([0, 1]);
    expect(fit([100, 100, 100, 100], 0, 243)).toEqual([0]);
  });

  it("never folds the active pill, wherever it sits", () => {
    expect(fit([100, 100, 100, 100], 3, 250)).toEqual([0, 3]);
    expect(fit([100, 100, 100, 100], 2, 100)).toEqual([2]);
  });

  it("keeps the pills before the first that does not fit, so a later narrow one folds too", () => {
    // The wide second pill doesn't fit; the narrow third folds with it, keeping tab order.
    expect(fit([100, 300, 20], 0, 260)).toEqual([0]);
  });

  it("folds every pill when none is active and none fits beside the fold", () => {
    expect(fit([100, 100], -1, 60)).toEqual([]);
  });

  it("measures what fits rather than counting: narrow pills all stay where wide ones fold", () => {
    expect(fit([40, 40, 40, 40, 40], 0, 208)).toEqual([0, 1, 2, 3, 4]);
    expect(fit([90, 90, 90, 90, 90], 0, 208)).toEqual([0]);
  });
});
