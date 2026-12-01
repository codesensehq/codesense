// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sheet = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/agents/lib/launch-sheet", () => ({ openLaunchSheet: sheet.open }));

import type { AgentSessionRow } from "@/tauri/commands";

import { EndedAgentPlaceholder, endedReason } from "./ended-agent-placeholder";

const ROW = {
  handle: "_worker/acme/delivery/dev-418",
  displayName: "dev",
  agentRevision: "dev@3",
  role: "dev",
  launchedBy: "_worker/acme/delivery/story-418",
  startedWith: "build the pin list",
} as unknown as AgentSessionRow;

const props = (over = {}) => ({
  teamKey: "acme:delivery",
  name: "dev",
  storyId: "418",
  row: ROW,
  worktreeGone: null,
  onRemove: vi.fn(),
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("EndedAgentPlaceholder", () => {
  it("offers Resume and Remove, and Resume launches nothing by itself", () => {
    const p = props();
    render(<EndedAgentPlaceholder {...p} />);
    expect(screen.getByRole("group", { name: "dev ended" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(sheet.open).toHaveBeenCalledWith({
      teamKey: "acme:delivery",
      agentKey: "dev",
      name: "dev",
      role: "dev",
      managerHandle: "_worker/acme/delivery/story-418",
      storyId: "418",
      task: "build the pin list",
      face: undefined,
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(p.onRemove).toHaveBeenCalled();
  });

  it("shows the reason instead of Resume once the worktree is gone", () => {
    render(<EndedAgentPlaceholder {...props({ worktreeGone: { pr: 1291 } })} />);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.getByTestId("ended-agent-reason").textContent).toBe(
      "Ended: the story merged in #1291",
    );
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("leaves the PR out when it is not known", () => {
    expect(endedReason({ pr: null })).toBe("Ended: the story merged");
  });
});
