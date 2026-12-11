// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { Org } from "@/shared/types/domain";

import { reposOf } from "./workspaces-tree";

const org = (slug: string, teams: string[], extra: Partial<Org> = {}): Org =>
  ({
    slug,
    display_name: slug[0].toUpperCase() + slug.slice(1),
    org_root: `/ctx/${slug}`,
    teams: teams.map((name) => ({ name, source_repos: [] })),
    ...extra,
  }) as unknown as Org;

describe("reposOf", () => {
  const orgs = [org("acme", ["web"]), org("northwind", ["app", "ops"]), org("solo", [])];

  it("lists the window's repo first, on the window's own team", () => {
    const repos = reposOf(orgs, [], {}, "northwind:ops");
    expect(repos.map((r) => r.key)).toEqual(["northwind", "acme", "solo"]);
    expect(repos[0]).toEqual({ key: "northwind", name: "Northwind", teamKey: "northwind:ops" });
  });

  it("reads another repo through the team last used there, else its first", () => {
    const repos = reposOf(orgs, [], { acme: "gone", northwind: "ops" }, "acme:web");
    expect(repos.find((r) => r.key === "northwind")?.teamKey).toBe("northwind:ops");
    expect(repos.find((r) => r.key === "acme")?.teamKey).toBe("acme:web");
    expect(repos.find((r) => r.key === "solo")?.teamKey).toBe("solo:_none");
  });

  it("leaves out a turned-off repo, unless the window shows it", () => {
    expect(reposOf(orgs, ["acme"], {}, "northwind:app").map((r) => r.key)).toEqual([
      "northwind",
      "solo",
    ]);
    expect(reposOf(orgs, ["acme"], {}, "acme:web").map((r) => r.key)).toContain("acme");
  });
});
