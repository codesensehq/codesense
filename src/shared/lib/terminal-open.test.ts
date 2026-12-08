// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { hasPainted, isFreshOpen, noteFreshOpen, notePainted } from "./terminal-open";

describe("the painted latch", () => {
  it("is false for a session that never drew a frame in this run", () => {
    expect(hasPainted("latch-never")).toBe(false);
  });

  it("holds once a session painted, whether or not it was opened fresh", () => {
    notePainted("latch-restored");
    expect(hasPainted("latch-restored")).toBe(true);
    expect(isFreshOpen("latch-restored")).toBe(false);
    noteFreshOpen("latch-fresh");
    expect(hasPainted("latch-fresh")).toBe(false);
  });
});
