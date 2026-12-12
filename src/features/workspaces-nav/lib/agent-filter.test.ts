// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { agentFilter } from "./agent-filter";

const rows = [
  { name: "Reviewer", description: "Reads diffs" },
  { name: "Planner", description: "Writes stories" },
  { name: "Scratch", description: "My own" },
] as const;

const names = (query: string) => {
  const keep = agentFilter(query);
  return rows.filter((r) => !keep || keep(r)).map((r) => r.name);
};

describe("agentFilter", () => {
  it("keeps everyone on an empty search", () => {
    expect(agentFilter("  ")).toBeUndefined();
  });

  it("matches name and description, case-insensitively", () => {
    expect(names("diffs")).toEqual(["Reviewer"]);
    expect(names("PLANNER")).toEqual(["Planner"]);
    expect(names("reads   diffs")).toEqual(["Reviewer"]);
  });

  it("has no team token: team: is plain text and matches no agent", () => {
    expect(names("team:api")).toEqual([]);
    expect(names("diffs team:web")).toEqual([]);
  });
});
