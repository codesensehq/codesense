// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { agentFilter } from "./agent-filter";

const rows = [
  { name: "Reviewer", description: "Reads diffs", scope: "team", org: "acme", team: "web" },
  { name: "Planner", description: "Writes stories", scope: "team", org: "acme", team: "api" },
  { name: "Scratch", description: "My own", scope: "personal", org: "acme", team: "" },
] as const;

const names = (query: string) => {
  const keep = agentFilter(query);
  return rows.filter((r) => !keep || keep(r)).map((r) => r.name);
};

describe("agentFilter", () => {
  it("keeps everyone on an empty search", () => {
    expect(agentFilter("  ")).toBeUndefined();
  });

  it("matches name and description, and team: on the team", () => {
    expect(names("diffs")).toEqual(["Reviewer"]);
    expect(names("team:api")).toEqual(["Planner"]);
    expect(names("team:acme")).toEqual(["Reviewer", "Planner"]);
    expect(names("team:web stories")).toEqual([]);
  });
});
