// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const counts = vi.hoisted(() => ({ needsYou: 0 }));

vi.mock("./nav-agents-view", () => ({ NavAgentsView: () => <p>saved agents</p> }));
vi.mock("@/features/agents-live/components/live-agents", () => ({
  LiveAgents: () => <p>running sessions</p>,
}));
vi.mock("@/features/viewer/hooks/use-team-agents", () => ({
  useTeamAgentCounts: () => ({ agents: 3, needsYou: counts.needsYou }),
}));

import { useAgentsNavTabStore } from "../lib/agents-nav-tab";
import { NavAgentsSection } from "./nav-agents-section";

const tab = (name: RegExp | string) => screen.getByRole("tab", { name });
const pane = (id: "management" | "live") =>
  document.querySelector<HTMLElement>(`[data-agents-pane="${id}"]`);

describe("NavAgentsSection", () => {
  beforeEach(() => {
    counts.needsYou = 0;
    useAgentsNavTabStore.setState({ tab: "live", history: false, nonce: 0 });
  });

  it("offers both tabs, always available, with no count when nothing needs you", () => {
    render(<NavAgentsSection teamKey="org:team" />);
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(tab("Agent management").getAttribute("aria-disabled")).toBeNull();
    expect(tab("Live agents").getAttribute("aria-disabled")).toBeNull();
    expect(tab("Live agents").hasAttribute("disabled")).toBe(false);
  });

  it("opens a new window on Live agents, focusable first; management is one click away", async () => {
    const { openAgentManagement } = await import("../lib/agents-nav-tab");
    useAgentsNavTabStore.setState(useAgentsNavTabStore.getInitialState());
    render(<NavAgentsSection teamKey="org:team" />);
    expect(tab("Live agents").getAttribute("aria-selected")).toBe("true");
    expect(tab("Live agents").getAttribute("tabindex")).toBe("0");
    expect(tab("Agent management").getAttribute("tabindex")).toBe("-1");
    fireEvent.click(tab("Agent management"));
    expect(tab("Agent management").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(tab("Live agents"));
    act(() => openAgentManagement());
    expect(tab("Agent management").getAttribute("aria-selected")).toBe("true");
  });

  it("keeps two separate lists: switching only hides the other", () => {
    render(<NavAgentsSection teamKey="org:team" />);
    expect(pane("management")?.hidden).toBe(true);
    expect(pane("live")?.hidden).toBe(false);
    fireEvent.click(tab("Agent management"));
    expect(pane("management")?.hidden).toBe(false);
    expect(pane("live")?.hidden).toBe(true);
    expect(pane("management")?.textContent).toBe("saved agents");
    expect(pane("live")?.textContent).toBe("running sessions");
  });

  it("names the badge on the Live tab: 'Live agents, N need you'", () => {
    counts.needsYou = 2;
    render(<NavAgentsSection teamKey="org:team" />);
    expect(tab("Live agents, 2 need you")).toBeTruthy();
  });

  it("moves between tabs with the arrow, Home and End keys, on a roving tab stop", () => {
    render(<NavAgentsSection teamKey="org:team" />);
    const live = tab("Live agents");
    expect(live.getAttribute("tabindex")).toBe("0");
    expect(tab("Agent management").getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(live, { key: "Home" });
    expect(tab("Agent management").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tab("Agent management"), { key: "End" });
    expect(tab("Live agents").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tab("Live agents"), { key: "ArrowLeft" });
    expect(tab("Agent management").getAttribute("aria-selected")).toBe("true");
  });

  it("opens Live when asked from elsewhere, in its history when it says so", async () => {
    const { openLiveAgents } = await import("../lib/agents-nav-tab");
    render(<NavAgentsSection teamKey="org:team" />);
    act(() => openLiveAgents({ history: true }));
    expect(tab("Live agents").getAttribute("aria-selected")).toBe("true");
    expect(useAgentsNavTabStore.getState().history).toBe(true);
  });
});
