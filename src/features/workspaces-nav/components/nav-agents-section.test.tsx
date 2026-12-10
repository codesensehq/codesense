// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const agents = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("@/features/agents-live/components/live-agents", () => ({
  LiveAgents: () => <p>running sessions</p>,
}));
vi.mock("@/features/agents/agents-virtual-tab", () => ({ openAgents: agents.open }));

import { openLiveAgents, useAgentsNavTabStore } from "../lib/agents-nav-tab";
import { NavAgentsSection } from "./nav-agents-section";

describe("NavAgentsSection", () => {
  beforeEach(() => {
    agents.open.mockClear();
    useAgentsNavTabStore.setState({ history: false, nonce: 0 });
  });

  it("is one live list, with no Agent management / Live agents tabs", () => {
    render(<NavAgentsSection teamKey="org:team" />);
    expect(screen.getByText("running sessions")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("opens the Agents app from its one Manage agents entry", () => {
    render(<NavAgentsSection teamKey="org:team" />);
    fireEvent.click(screen.getByRole("button", { name: "Manage agents" }));
    expect(agents.open).toHaveBeenCalledTimes(1);
  });

  it("opens the live list's history when asked from elsewhere", () => {
    render(<NavAgentsSection teamKey="org:team" />);
    act(() => openLiveAgents({ history: true }));
    expect(useAgentsNavTabStore.getState().history).toBe(true);
  });
});
