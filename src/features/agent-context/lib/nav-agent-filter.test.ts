// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { agentPathFilter, findAgentByToken, parseAgentToken } from "./nav-agent-filter";

describe("parseAgentToken", () => {
  it("takes the agent: token out of the text", () => {
    expect(parseAgentToken("plan agent:Ada notes")).toEqual({ text: "plan notes", agent: "ada" });
    expect(parseAgentToken("plain words")).toEqual({ text: "plain words" });
  });
});

describe("findAgentByToken", () => {
  const agents = [{ name: "Adam" }, { name: "Ada" }, { name: "Grace Hopper" }];
  it("prefers an exact name, then a prefix, then a part", () => {
    expect(findAgentByToken(agents, "ada")?.name).toBe("Ada");
    expect(findAgentByToken(agents, "gra")?.name).toBe("Grace Hopper");
    expect(findAgentByToken(agents, "hopper")?.name).toBe("Grace Hopper");
    expect(findAgentByToken(agents, "zed")).toBeUndefined();
  });
});

describe("agentPathFilter", () => {
  it("keeps paths in or partly in the agent's context, and drops the rest", () => {
    const keep = agentPathFilter({
      relOf: (abs) => (abs.startsWith("/team/") ? abs.slice(6) : null),
      membership: (rel) => ({
        state: rel === "docs" ? "partial" : rel.startsWith("docs/a") ? "in" : "out",
      }),
    });
    expect(keep("/team/docs")).toBe(true);
    expect(keep("/team/docs/a.md")).toBe(true);
    expect(keep("/team/docs/b.md")).toBe(false);
    expect(keep("/elsewhere/docs/a.md")).toBe(false);
  });
});
