// SPDX-License-Identifier: MIT
/** An agent chat tab's status ring, from the agents list's status mark. */
import { describe, expect, it } from "vitest";

import { ringWithRollUp, tabRingOf, tabRingWith } from "./tab-status-ring";

describe("tabRingOf", () => {
  it("rings working green (the pulsing one), needs yellow, ready green, failed red, stopped grey", () => {
    expect(tabRingOf("thinking")).toBe("working");
    expect(tabRingOf("tool")).toBe("working");
    for (const mark of ["question", "permission", "blocked"] as const) {
      expect(tabRingOf(mark)).toBe("needs");
    }
    expect(tabRingOf("ready")).toBe("ready");
    expect(tabRingOf("crashed")).toBe("failed");
    expect(tabRingOf("error")).toBe("failed");
    expect(tabRingOf("ended")).toBe("stopped");
  });

  it("draws no ring while stalled, idle or unknown: the mark says so", () => {
    for (const mark of ["stalled", "unknown", "offline", null, undefined] as const) {
      expect(tabRingOf(mark)).toBeNull();
    }
  });
});

describe("ringWithRollUp", () => {
  it("rings a lead yellow for a wait below it, unless it waits itself or failed", () => {
    expect(ringWithRollUp("working", true)).toBe("needs");
    expect(ringWithRollUp(null, true)).toBe("needs");
    expect(ringWithRollUp("failed", true)).toBe("failed");
    expect(ringWithRollUp("needs", true)).toBe("needs");
    expect(ringWithRollUp("ready", false)).toBe("ready");
  });
});

describe("tabRingWith", () => {
  it("is yellow exactly when the needs-you set holds the agent's item, whatever its mark says", () => {
    // A merge card from a working agent: the set's, so the ring agrees with the tab's flag.
    expect(tabRingWith("thinking", true)).toBe("needs");
    expect(tabRingWith(null, true)).toBe("needs");
    // A mark that says it waits, with nothing in the set: no yellow ring.
    expect(tabRingWith("question", false)).toBeNull();
    // Every other ring is the mark's.
    expect(tabRingWith("thinking", false)).toBe("working");
    expect(tabRingWith("crashed", false)).toBe("failed");
  });
});
