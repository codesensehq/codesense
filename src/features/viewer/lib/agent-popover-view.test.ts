// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  agentPopoverView,
  rememberAgentPopoverView,
  resetAgentPopoverViews,
} from "./agent-popover-view";

describe("the agent popover's view per agent", () => {
  afterEach(() => {
    resetAgentPopoverViews();
    vi.restoreAllMocks();
  });

  it("is chat until the person leaves an agent on CLI, and each agent keeps its own", () => {
    expect(agentPopoverView("acme:core", "lead")).toBe("chat");
    rememberAgentPopoverView("acme:core", "lead", "cli");
    expect(agentPopoverView("acme:core", "lead")).toBe("cli");
    expect(agentPopoverView("acme:core", "dev")).toBe("chat");
    // One handle in two teams is two agents.
    expect(agentPopoverView("acme:web", "lead")).toBe("chat");
    rememberAgentPopoverView("acme:core", "lead", "chat");
    expect(agentPopoverView("acme:core", "lead")).toBe("chat");
  });

  it("reads anything it can't use as chat, and a storage that fails changes nothing", () => {
    localStorage.setItem("codesense.agents.popover.view", '{"x":"tile","y":3}');
    expect(agentPopoverView("acme:core", "lead")).toBe("chat");
    localStorage.setItem("codesense.agents.popover.view", "not json");
    expect(agentPopoverView("acme:core", "lead")).toBe("chat");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(() => rememberAgentPopoverView("acme:core", "lead", "cli")).not.toThrow();
  });

  it("keeps the newest 200 agents' choices", () => {
    for (let i = 0; i < 205; i++) rememberAgentPopoverView("t", `a${i}`, "cli");
    expect(agentPopoverView("t", "a0")).toBe("chat");
    expect(agentPopoverView("t", "a204")).toBe("cli");
    expect(
      Object.keys(JSON.parse(localStorage.getItem("codesense.agents.popover.view")!)),
    ).toHaveLength(200);
  });
});
