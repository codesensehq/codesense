// SPDX-License-Identifier: MIT
/** An agent chat tab's status ring, from the agents list's status mark. */
import { describe, expect, it } from "vitest";

import { tabRingOf } from "./tab-status-ring";

describe("tabRingOf", () => {
  it("rings working green (the pulsing one), needs yellow, ready green, failed red, stopped grey", () => {
    expect(tabRingOf("thinking")).toBe("working");
    expect(tabRingOf("tool")).toBe("working");
    for (const mark of ["question", "permission", "blocked", "stalled"] as const) {
      expect(tabRingOf(mark)).toBe("needs");
    }
    expect(tabRingOf("ready")).toBe("ready");
    expect(tabRingOf("crashed")).toBe("failed");
    expect(tabRingOf("error")).toBe("failed");
    expect(tabRingOf("ended")).toBe("stopped");
  });

  it("draws no ring while idle or unknown", () => {
    for (const mark of ["unknown", "offline", null, undefined] as const) {
      expect(tabRingOf(mark)).toBeNull();
    }
  });
});
