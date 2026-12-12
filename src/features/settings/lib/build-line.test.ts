// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { buildCopy, buildLine } from "./build-line";

const id = {
  version: "0.1.1",
  sha: "6de0eff5f",
  branch: "integration/tiles-mw-memes",
  builtAt: "2026-12-10T22:00Z",
  features: ["browser-engine"],
  profile: "release",
};

describe("buildLine", () => {
  it("reads version · sha · features · UTC time", () => {
    expect(buildLine(id)).toBe("0.1.1 · 6de0eff5f · browser-engine · 2026-12-10 22:00");
  });

  it("leaves out the features part when there are none", () => {
    expect(buildLine({ ...id, features: [] })).toBe("0.1.1 · 6de0eff5f · 2026-12-10 22:00");
  });

  it("says unknown for what a build outside git could not read", () => {
    expect(buildLine({ ...id, sha: "unknown", builtAt: "unknown", features: [] })).toBe(
      "0.1.1 · unknown · unknown",
    );
  });

  it("copies the line with its branch and profile", () => {
    expect(buildCopy(id)).toBe(
      "CodeSense 0.1.1 · 6de0eff5f · browser-engine · 2026-12-10 22:00 UTC (branch integration/tiles-mw-memes, release)",
    );
  });
});
