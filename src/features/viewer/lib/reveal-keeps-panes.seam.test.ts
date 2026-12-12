// SPDX-License-Identifier: MIT
/**
 * A reveal never opens, closes or resizes a pane: the pane state is the same before and after
 * every way a person or an agent is taken to a terminal (Go to it, an agent row's click, an agents
 * list Live click, a Hidden tab's Show, an attention landing, a needs-you jump). With the bottom
 * pane hidden and the terminal only drawn there, a toast offers that pane's own toggle instead.
 * ⌘K's workspace switch is an open, which `viewer-store.open-leaves-panes.test.ts` covers.
 */
import { act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Seam: the real viewer store over the test terminal host, the real org and roster stores and the
// real reveal paths. Only toasts and the Tauri boundary are faked.

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/shared/lib/private-terminal-authority", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/private-terminal-authority")>()),
  acceptsPrivateAuthority: () => true,
  currentPrivateAuthorityEpoch: () => "7",
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  dashboardForegroundSession: vi.fn(async () => {}),
  dashboardListSessions: vi.fn(async () => []),
  saveAppState: vi.fn(async () => {}),
  pushViewerState: vi.fn(async () => {}),
}));

import { toast } from "sonner";

import { goToSession as goToAgentsLiveSession } from "@/features/agents-live/lib/go-to-session";
import { readPlaceInput, selectSessionPlace } from "@/features/agents-live/lib/session-place";
import { goToSession } from "@/features/inbox/actions";
import { registerMachineLookup } from "@/features/machines/lib/machine-offline";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { routeToAttention } from "@/features/viewer/lib/attention-alerts-controller";
import { showAgent } from "@/features/viewer/lib/show-agent";
import { showTab } from "@/features/viewer/lib/terminal-tab-keys";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";
import type { AgentSessionRow } from "@/tauri/commands";

installTerminalLayoutHarness();

const TEAM = "acme:core";
const s = () => useViewerStore.getState();
const settle = () => act(async () => {});

const row = (sessionId: string): AgentSessionRow => ({
  handle: `h-${sessionId}`,
  sessionId,
  kind: "dashboard-launched",
  alive: true,
  backgrounded: false,
  startedWith: null,
  startedAtMs: null,
  launcher: null,
  lastOutputMs: null,
  displayName: "Coordinator",
});

const panes = () => {
  const v = s();
  return {
    layoutMode: v.layoutMode,
    terminalVisible: v.terminalVisible,
    lastTerminalMode: v.lastTerminalMode,
    terminalSplitRatio: v.terminalSplitRatio,
    rightPaneOpen: v.rightPaneOpen,
    rightPaneRatio: v.rightPaneRatio,
    navCollapsed: v.navCollapsed,
    sidebarWidth: v.settings?.sidebarWidth,
  };
};

/** Each reveal, taking the person to session `s-b` in workspace `w2`. */
const reveals: [string, () => Promise<unknown>][] = [
  ["Go to it", () => goToSession("h-s-b")],
  ["an agent row's click", () => showAgent(row("s-b"), { teamKey: TEAM, inWorkspace: true })],
  [
    "an agents list Live click",
    async () => goToAgentsLiveSession(selectSessionPlace(readPlaceInput(row("s-b"), TEAM, null))),
  ],
  [
    "a Hidden tab's Show",
    async () => {
      s().hideTerminalTab(TEAM, "s-b", "w2");
      await settle();
      return showAgent(row("s-b"), { teamKey: TEAM });
    },
  ],
  ["an attention landing", () => showTab(TEAM, "w2", "s-b")],
  [
    "a needs-you jump",
    () =>
      routeToAttention({ sessionId: "s-b", kind: "question" }, {
        bringWindowForward: async () => {},
      } as Parameters<typeof routeToAttention>[1]),
  ],
];

const states = [
  ["hidden", { layoutMode: "viewer", terminalVisible: false, rightPaneOpen: false }],
  ["shown", { layoutMode: "shared", terminalVisible: true, rightPaneOpen: true }],
  ["full screen", { layoutMode: "console", terminalVisible: true, rightPaneOpen: false }],
] as const;

describe.each([
  ["classic", false],
  ["bottom slot", true],
])("a reveal leaves the panes alone (%s)", (_layout, slot) => {
  beforeEach(async () => {
    vi.clearAllMocks();
    registerMachineLookup(() => null);
    useOrgStore.setState({
      activeOrgSlug: "acme",
      activeTeamName: "core",
      orgs: [{ slug: "acme", teams: [{ name: "core" }] }] as ReturnType<
        typeof useOrgStore.getState
      >["orgs"],
      shownTeamsByOrgSlug: {},
      disabledOrgSlugs: [],
    });
    useViewerStore.setState({
      workspaces: {
        [TEAM]: [
          { id: "w1", kind: "generic", cwd: "/w1", status: "ready" },
          { id: "w2", kind: "generic", cwd: "/w2", status: "ready" },
        ],
      },
      softClosedWorkspaces: {},
      activeWorkspace: { [TEAM]: "w1" },
    });
    s().applyLayout({ kind: "bottomSlot", on: slot });
    seedTerminalTabs(TEAM, "w1", ["s-a"], { active: "s-a" });
    seedTerminalTabs(TEAM, "w2", ["s-b", "s-c"], { active: "s-c" });
    useAgentListProjectionStore.setState({ sessions: [row("s-a"), row("s-b")], error: null });
    await settle();
  });

  describe.each(states)("with the panes %s", (label, seed) => {
    it.each(reveals)("%s", async (_name, reveal) => {
      useViewerStore.setState({
        ...seed,
        lastTerminalMode: "shared",
        terminalSplitRatio: 0.37,
        rightPaneRatio: 0.29,
      });
      const before = panes();
      await act(async () => {
        await reveal();
      });
      expect(panes()).toEqual(before);
      const offers = vi
        .mocked(toast)
        .mock.calls.filter(
          ([, data]) =>
            (data?.action as { label?: string } | undefined)?.label === "Open bottom pane",
        );
      expect(offers.length).toBe(label === "hidden" ? 1 : 0);
    });
  });

  it("the toast's Open bottom pane is the pane's own toggle", async () => {
    useViewerStore.setState({
      layoutMode: "viewer",
      terminalVisible: false,
      lastTerminalMode: "shared",
    });
    await act(async () => {
      await goToSession("h-s-b");
    });
    const [message, data] = vi.mocked(toast).mock.calls.at(-1)!;
    expect(message).toBe("Coordinator's terminal is in the bottom pane, which is hidden.");
    const action = data?.action as { label: string; onClick: () => void };
    expect(action.label).toBe("Open bottom pane");
    act(() => action.onClick());
    expect(s().layoutMode).toBe("shared");
  });
});
