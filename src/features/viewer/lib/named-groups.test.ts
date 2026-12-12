// SPDX-License-Identifier: MIT
import { describe, it, expect } from "vitest";
import { sanitizeWorkspaceGroups, validateGroupName } from "./named-groups";
const groups = [{ id: "one", name: "Release checks", workspaceIds: ["b", "a"] }];
describe("custom workspace groups", () => {
  it("sanitizes without losing stable ids of closed members", () => {
    expect(
      sanitizeWorkspaceGroups({
        t: [
          ...groups,
          { ...groups[0] },
          { id: "x", name: " release CHECKS ", workspaceIds: [] },
          { id: "z", name: "Other", workspaceIds: ["b", "closed", "closed", null] },
        ],
      }),
    ).toEqual({ t: [...groups, { id: "z", name: "Other", workspaceIds: ["closed"] }] });
  });
  it("validates names once, allowing case-only renames", () => {
    expect(validateGroupName(groups, " RELEASE CHECKS ")).toContain("already");
    expect(validateGroupName(groups, " RELEASE CHECKS ", "one")).toBeNull();
    expect(validateGroupName(groups, " ")).toContain("Type a name");
    expect(validateGroupName(groups, "x".repeat(81))).toContain("80");
  });
});
