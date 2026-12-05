// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePaneStore } from "@/features/shell/right-pane/panes/pane-store";
import { useOrgStore } from "@/shared/stores/org-store";
import type { PaneEntry, PaneListing } from "@/tauri/commands";

const host = vi.hoisted(() => ({ props: null as any }));
vi.mock("@/features/shell/slots/slot-dashboard-host", () => ({
  SlotDashboardHost: (props: any) => {
    host.props = props;
    return <div data-testid="slot-host" />;
  },
}));
const builtin = vi.hoisted(() => ({ listing: null as any }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  listBuiltinPanes: vi.fn(async () => builtin.listing),
}));

import { LiveAgents } from "./live-agents";

const entry = (over: Partial<PaneEntry> = {}): PaneEntry => ({
  id: "agent-list",
  scope: "team",
  title: "Agents",
  path: "/built-in/agent-list.html",
  panesDir: "/built-in",
  panelId: "pane:agent-list",
  status: "ready",
  dashboardRef: { scope: "built-in", org: "acme", id: "agent-list" },
  ...over,
});
const listing = (panes: PaneEntry[]): PaneListing => ({
  contentRoot: "/content",
  chain: ["widgets"],
  panes,
});

describe("LiveAgents in the nav", () => {
  beforeEach(() => {
    host.props = null;
    useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "widgets" });
    usePaneStore.setState({ teamKey: null, listing: null } as never);
    builtin.listing = listing([entry()]);
  });

  it("mounts the built-in agent-list pane through the slot host, under its own panel id", async () => {
    render(<LiveAgents teamKey="acme:widgets" density="nav" active />);
    await screen.findByTestId("slot-host");
    expect(host.props.slotId).toBe("dock");
    expect(host.props.entry.id).toBe("agent-list");
    expect(host.props.entry.dashboardRef.scope).toBe("built-in");
    expect(host.props.panelId).not.toBe(host.props.entry.panelId);
    expect(host.props.contentRoot).toBe("/content");
    expect(host.props.visible).toBe(true);
    expect(host.props.headerless).toBe(true);
  });

  it("is hidden to the pane while its tab is not shown", async () => {
    render(<LiveAgents teamKey="acme:widgets" density="nav" active={false} />);
    await screen.findByTestId("slot-host");
    expect(host.props.visible).toBe(false);
  });

  it("uses the team's own listing when it already holds the built-in entry", () => {
    usePaneStore.setState({
      teamKey: "acme:widgets",
      listing: listing([entry({ path: "/team/agent-list.html" })]),
    } as never);
    render(<LiveAgents teamKey="acme:widgets" density="nav" active />);
    expect(host.props.entry.path).toBe("/team/agent-list.html");
  });

  it("draws nothing until the built-in pane is found", async () => {
    builtin.listing = listing([]);
    render(<LiveAgents teamKey="acme:widgets" density="nav" active />);
    expect(screen.queryByTestId("slot-host")).toBeNull();
    expect(screen.getByTestId("live-agents")).toBeTruthy();
  });
});
