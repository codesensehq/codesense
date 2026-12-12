// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { navDrawnCollapsed } from "./nav-drawn";

describe("navDrawnCollapsed", () => {
  it("is the person's own state, open when they never set it", () => {
    const s = { navCollapsed: { "acme:core": true, "acme:ops": false } };
    expect(navDrawnCollapsed(s, "acme:core")).toBe(true);
    expect(navDrawnCollapsed(s, "acme:ops")).toBe(false);
    expect(navDrawnCollapsed(s, "acme:docs")).toBe(false);
  });
});
