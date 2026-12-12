// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { createMockAgents } from "@/app/mock/handlers/agents";
import { MockEventBus } from "@/app/mock/mock-events";
import { createInvokeRouter } from "@/app/mock/mock-router";
import { buildTauriInternals } from "@/app/mock/tauri-internals";
import { resetAgentsStoreForTests, useAgentsStore } from "@/features/agents/stores/agents-store";
import { resetRoutinesStoreForTests } from "@/features/routines/stores/routines-store";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import { AgentListColumn } from "./agent-list-column";

/**
 * The Agents app's agent list, with tiles on, over the mock agents backend (one session already
 * runs Triage): a click on an agent opens its definition in the main area, running or not, and
 * never shows the bottom pane. The live-session Show is a spy, so a click that reached it fails.
 */

const { openTabs, showSession } = vi.hoisted(() => ({
  openTabs: [] as string[],
  showSession: vi.fn(),
}));

vi.mock("@/shared/lib/open-management-tab", () => ({
  openManagementTab: (path: string) => openTabs.push(path),
}));

vi.mock("@/features/viewer/lib/show-agent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showAgent: showSession,
}));

const TRIAGE = "acme/backend/triage";
const { terminalLayout: flagOff, terminalSplitRatio } = useViewerStore.getState();
const { load } = useInboxSessionsStore.getState();

beforeEach(() => {
  openTabs.length = 0;
  showSession.mockClear();
  resetAgentsStoreForTests();
  resetRoutinesStoreForTests();
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "backend" });
  useViewerStore.setState({
    terminalLayout: { ...flagOff, tiles: true },
    workspacePanelCollapsed: true,
    layoutMode: "viewer",
    terminalVisible: false,
    agentsListFilter: null,
  });
  const events = new MockEventBus();
  const world = createMockAgents(events, { running: [`${TRIAGE}@3`] });
  // Triage's live session, in the shared session list and the roster, so a click has a live
  // session it could show.
  useInboxSessionsStore.setState({
    sessions: [
      {
        handle: "mock-agent-1",
        displayName: "Triage 1",
        state: "running",
        launchedBy: null,
        unread: null,
        oldestUnreadAt: null,
        agent: TRIAGE,
      },
    ],
    load: async () => {},
  });
  useAgentListProjectionStore.setState({
    sessions: [
      { handle: "mock-agent-1", sessionId: "mock-agent-1", alive: true } as AgentSessionRow,
    ],
  });
  const internals = buildTauriInternals(
    createInvokeRouter({ ...events.handlers(), ...world.handlers }),
  );
  events.bind(internals.runCallback);
  const w = window as unknown as Record<string, unknown>;
  w.__TAURI_INTERNALS__ = internals;
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
});

afterEach(() => {
  cleanup();
  resetAgentsStoreForTests();
  resetRoutinesStoreForTests();
  useAgentListProjectionStore.setState({ sessions: null });
  useInboxSessionsStore.setState({ sessions: null, load });
  useViewerStore.setState({ terminalLayout: flagOff, terminalSplitRatio });
});

const rowOf = (key: string) =>
  screen.getAllByTestId("agent-row").find((r) => r.dataset.agentKey === key)!;

/** Renders the view, waits for Triage to list its live session, and clicks its row. */
async function clickTriage(): Promise<string[]> {
  render(
    <TooltipProvider>
      <AgentListColumn />
    </TooltipProvider>,
  );
  await waitFor(() => expect(within(rowOf(TRIAGE)).getByTestId("agent-running")).toBeTruthy());
  const layout: string[] = [];
  const stop = useViewerStore.subscribe((s) => layout.push(`${s.layoutMode}:${s.terminalVisible}`));
  fireEvent.click(within(rowOf(TRIAGE)).getByRole("button", { name: "Open Triage" }));
  stop();
  return layout;
}

describe("AgentListColumn with tiles on: an agent click opens its definition, never the bottom pane", () => {
  it("with the pane collapsed, a running agent's click leaves it collapsed for every write", async () => {
    const layout = await clickTriage();
    expect(layout.filter((l) => l !== "viewer:false")).toEqual([]);
    expect(showSession).not.toHaveBeenCalled();
    expect(useAgentsStore.getState().selectedKey).toBe(TRIAGE);
    expect(openTabs).toContain("virtual://agents");
    expect(useViewerStore.getState().workspacePanelCollapsed).toBe(true);
  });

  it("with the pane open, the click keeps it open at its height", async () => {
    useViewerStore.setState({
      layoutMode: "shared",
      terminalVisible: true,
      terminalSplitRatio: 0.37,
    });
    await clickTriage();
    const s = useViewerStore.getState();
    expect(showSession).not.toHaveBeenCalled();
    expect(s.layoutMode).toBe("shared");
    expect(s.terminalVisible).toBe(true);
    expect(s.terminalSplitRatio).toBe(0.37);
    expect(useAgentsStore.getState().selectedKey).toBe(TRIAGE);
  });
});
