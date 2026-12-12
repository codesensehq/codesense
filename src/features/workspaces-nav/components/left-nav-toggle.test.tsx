// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const counts = vi.hoisted(() => ({ agents: 0, needsYou: 0, inbox: 0 }));
vi.mock("@/features/viewer/hooks/use-team-agents", () => ({
  useTeamAgentCounts: () => ({ agents: counts.agents, needsYou: counts.needsYou }),
}));
// The Inbox count is mail, not agents: it must never reach the Agents badge.
vi.mock("@/features/shell/lib/inbox-waiting", () => ({ useInboxWaiting: () => counts.inbox }));

import { LeftNavToggle } from "./left-nav-toggle";

beforeEach(() => Object.assign(counts, { agents: 0, needsYou: 0, inbox: 0 }));

const agentsRadio = () =>
  screen.getAllByRole("radio").find((r) => r.getAttribute("data-nav-view") === "agents")!;

describe("LeftNavToggle", () => {
  it("offers Context, Agents and Workspaces in that order, named for the reader", () => {
    render(<LeftNavToggle teamKey="acme/widgets" view="context" onChange={() => {}} />);
    const group = screen.getByRole("radiogroup");
    expect(group.getAttribute("aria-label")).toBe("Nav: Context, Agents or Workspaces");
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("data-nav-view"))).toEqual([
      "context",
      "agents",
      "workspaces",
    ]);
    expect(radios.map((r) => r.textContent)).toEqual(["Context", "Agents", "Workspaces"]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
  });

  it("steps through the views in nav order with the arrow keys", () => {
    const onChange = vi.fn();
    render(<LeftNavToggle teamKey="acme/widgets" view="context" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("agents");
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("workspaces");
  });

  it("badges Agents with the live agents that need you, as the Live agents tab does", () => {
    Object.assign(counts, { agents: 6, needsYou: 2, inbox: 189 });
    render(<LeftNavToggle teamKey="acme/widgets" view="context" onChange={() => {}} />);
    const agents = agentsRadio();
    expect(agents.getAttribute("aria-label")).toBe("Agents, 2 need you");
    expect(agents.textContent).toBe("Agents2");
  });

  it("shows no badge when no live agent needs you, however much mail waits", () => {
    Object.assign(counts, { agents: 6, needsYou: 0, inbox: 189 });
    render(<LeftNavToggle teamKey="acme/widgets" view="context" onChange={() => {}} />);
    const agents = agentsRadio();
    expect(agents.getAttribute("aria-label")).toBe("Agents");
    expect(agents.textContent).toBe("Agents");
  });
});
