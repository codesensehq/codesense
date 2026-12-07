// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AgentMoodBadge } from "@/features/viewer/components/agent-mood-badge";
import { readAgentMood } from "@/shared/lib/agent-mood";

describe("AgentMoodBadge", () => {
  it.each([
    ["sunny", "Going well"],
    ["cloudy", "Slowing down"],
    ["struggling", "Struggling"],
    ["blocked", "Blocked"],
  ] as const)("names the %s mood", (mood, word) => {
    render(<AgentMoodBadge mood={mood} topRight={false} />);
    const badge = screen.getByRole("img", { name: word });
    expect(badge).toHaveAttribute("data-mood", mood);
    expect(badge).toHaveAttribute("data-corner", "bottom-right");
  });

  it("moves to the top right when asked", () => {
    render(<AgentMoodBadge mood="cloudy" topRight />);
    expect(screen.getByRole("img")).toHaveAttribute("data-corner", "top-right");
  });
});

describe("readAgentMood", () => {
  it("reads the four moods and treats anything else as steady", () => {
    expect(readAgentMood("blocked")).toBe("blocked");
    expect(readAgentMood(undefined)).toBeNull();
    expect(readAgentMood("elated")).toBeNull();
  });
});
