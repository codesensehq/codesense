// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { Org } from "@/shared/types/domain";

import { agentPageHint, agentPageLabel } from "./agent-full-view";

const orgs = [
  {
    slug: "acme",
    org_root: "/r/acme",
    teams: [{ name: "widgets", source_repos: [], agent_page: "pages/agent-desk.html" }],
  },
] as unknown as Org[];
const page = "/r/acme/widgets/content/pages/agent-desk.html";
const team = { org: "acme", team: "widgets" };

describe("agentPageHint", () => {
  it("hints, naming the first agent, when the agent page opens with no session", () => {
    const agents = [{ handle: "lead" }, { handle: "dev" }];
    expect(agentPageHint({ orgs, team, filePath: page, hash: "", agents })).toEqual({
      label: "Agent desk",
      handle: "lead",
    });
  });
  it("hints with no handle when no agent can be resolved", () => {
    expect(
      agentPageHint({ orgs, team, filePath: page, hash: null, agents: [] })?.handle,
    ).toBeNull();
  });
  it("shows the page when the route names a session", () => {
    const agents = [{ handle: "lead" }];
    expect(agentPageHint({ orgs, team, filePath: page, hash: "#session=lead", agents })).toBeNull();
  });
  it("leaves other pages and teams alone", () => {
    const agents = [{ handle: "lead" }];
    const other = "/r/acme/widgets/content/pages/other.html";
    expect(agentPageHint({ orgs, team, filePath: other, hash: "", agents })).toBeNull();
    expect(agentPageHint({ orgs, team: null, filePath: page, hash: "", agents })).toBeNull();
  });
});

it("labels a page by its file name", () => {
  expect(agentPageLabel("/a/b/agent_desk.html")).toBe("Agent desk");
});
