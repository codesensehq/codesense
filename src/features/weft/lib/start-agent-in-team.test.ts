// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

// The empty CLI's "Start an agent" takes the dock's launch path, never a plain shell.
vi.mock("@/features/agents/lib/launch-sheet", () => ({ openLaunchSheet: vi.fn() }));
vi.mock("@/shared/stores/viewer-store", () => ({ createTerminalTab: vi.fn() }));

import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";
import { createTerminalTab } from "@/shared/stores/viewer-store";

import { startAgentInTeam } from "./open-fresh-agent";

beforeEach(() => vi.clearAllMocks());

describe("startAgentInTeam", () => {
  it("opens the agent launch sheet for the team, as the dock's Launch an agent does", () => {
    startAgentInTeam("acme:ops");
    expect(openLaunchSheet).toHaveBeenCalledExactlyOnceWith({ teamKey: "acme:ops", task: "" });
  });

  it("opens no plain shell tab", () => {
    startAgentInTeam("acme:ops");
    expect(createTerminalTab).not.toHaveBeenCalled();
  });
});
