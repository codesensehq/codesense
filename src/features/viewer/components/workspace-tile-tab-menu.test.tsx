// SPDX-License-Identifier: MIT
/**
 * A workspace tile's terminal tab menu: the other view first (Chat or CLI) for an agent's tab
 * in a bar too narrow for its flip, so the way between them is always there; Restart once the tab's process ended, and once its agent
 * ended in a shell that still runs (the agent launched again there); Edit agent for a saved
 * agent, running or ended, never a builtin one.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionRow } from "@/tauri/commands";

const end = vi.hoisted(() => ({ value: null as { kind: string } | null }));
vi.mock("./session-status-mark", () => ({ useSessionEnd: () => end.value }));
vi.mock("@/features/viewer/hooks/use-tab-timer-agent", () => ({ useTabTimerAgent: () => null }));
vi.mock("@/features/viewer/hooks/use-tab-agent-look", () => ({ useTabAgentLook: () => undefined }));
vi.mock("@/features/viewer/hooks/use-session-prompt", () => ({ useSessionPrompt: () => null }));
vi.mock("@/features/viewer/lib/role-chat-sessions", async (orig) => ({
  ...(await orig<typeof import("@/features/viewer/lib/role-chat-sessions")>()),
  useRoleChatSessions: () => [],
}));
vi.mock("@/features/agents/lib/agent-names", async (orig) => ({
  ...(await orig<typeof import("@/features/agents/lib/agent-names")>()),
  useAgentRows: () => ({
    rows: [
      { key: "acme/backend/triage", scope: "team" },
      { key: "builtin/claude", scope: "builtin" },
    ],
  }),
}));
const editor = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/agents/agents-virtual-tab", () => ({ openAgentEditor: editor.open }));
const diff = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/features/viewer/lib/cli-workspace/store/terminal-selectors", async (orig) => ({
  ...(await orig<typeof import("@/features/viewer/lib/cli-workspace/store/terminal-selectors")>()),
  useSessionHomeWorkspace: () => ({ id: "w-1", kind: "story" }),
  useSourceDiffShown: () => false,
  toggleSourceDiffShownAction: () => diff.calls.push("diff"),
}));
vi.mock("../lib/tile-key-actions", async (orig) => ({
  ...(await orig<typeof import("../lib/tile-key-actions")>()),
  focusTileCell: (_team: string, cell: string) => diff.calls.push(`focus:${cell}`),
}));
const tileActions = vi.hoisted(() => ({ restart: vi.fn() }));
vi.mock("@/features/viewer/lib/agent-tile-actions", () => ({
  restartCrashedAgent: tileActions.restart,
}));

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { TerminalTab } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { useAgentInboxRailStore } from "@/features/viewer/stores/agent-inbox-rail-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { FULL_BAR, TAB_FOLDERS_BELOW_PX, tabBarFit } from "@/shared/tiling/size-class";
import { TabBarFitContext } from "@/shared/tiling/use-tile-size-class";

import { WorkspaceTabMenu } from "./workspace-tile-tab-menu";

const TAB = { id: "sid-a", sessionId: "sid-a", name: "Triage" } as TerminalTab;
const actions = { onHideTab: vi.fn(), onEndTab: vi.fn(), onRestartTab: vi.fn() };

function agent(fields: Partial<AgentSessionRow>) {
  const row = {
    sessionId: TAB.sessionId,
    handle: "acme/backend#triage",
    kind: "registered",
    agentRevision: "acme/backend/triage@3",
    alive: true,
    ...fields,
  };
  useAgentListProjectionStore.setState({ sessions: [row] } as never);
}

function menu(width?: number) {
  render(
    <TabBarFitContext.Provider value={width === undefined ? FULL_BAR : tabBarFit(width)}>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button">More</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <WorkspaceTabMenu tab={TAB} teamKey="acme:backend" actions={actions} onRemind={vi.fn()} />
        </DropdownMenuContent>
      </DropdownMenu>
    </TabBarFitContext.Provider>,
  );
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

beforeEach(() => {
  vi.clearAllMocks();
  diff.calls = [];
  end.value = null;
  useAgentStateStore.setState({ launchBySession: {}, exitBySession: {} });
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
  useAgentListProjectionStore.setState({ sessions: [] } as never);
});

describe("a workspace tile's row for the other view", () => {
  const NARROW = TAB_FOLDERS_BELOW_PX - 1;
  const viewRows = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-agent-view-row]"));

  it("in a narrow bar leads an agent's menu, naming the other view with ⌘I; Chat shows the chat", () => {
    agent({});
    menu(NARROW);
    const rows = viewRows();
    expect(rows).toHaveLength(1);
    expect(screen.getAllByRole("menuitem")[0]).toBe(rows[0]);
    expect(rows[0]!.dataset.agentViewRow).toBe("chat");
    expect(rows[0]!.textContent).toMatch(/^Chat.*I$/);
    fireEvent.click(rows[0]!);
    expect(useAgentInboxRailStore.getState().bySession[TAB.sessionId]?.shown).toBe(true);
  });

  it("is not drawn while the bar has room for the flip", () => {
    agent({});
    menu(TAB_FOLDERS_BELOW_PX);
    expect(viewRows()).toEqual([]);
  });

  it("stays for an agent that ended, its Chat showing the history", () => {
    agent({ alive: false });
    menu(NARROW);
    expect(viewRows().map((row) => row.dataset.agentViewRow)).toEqual(["chat"]);
  });

  it("is not drawn for a plain shell", () => {
    menu(NARROW);
    expect(viewRows()).toEqual([]);
  });
});

describe("a workspace tile's tab menu", () => {
  it("offers no Restart while the agent runs, and Edit agent for its saved definition", () => {
    agent({});
    const items = menu();
    expect(items).not.toContain("Restart");
    expect(items).toContain("Edit agent");
  });

  it("Restart starts a new process in a tab whose process ended", () => {
    agent({ alive: false });
    end.value = { kind: "exited" };
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart" }));
    expect(actions.onRestartTab).toHaveBeenCalledWith(TAB.id);
    expect(tileActions.restart).not.toHaveBeenCalled();
  });

  it("an agent that ended in a live shell keeps Edit agent, and Restart launches it there again", () => {
    agent({ alive: false });
    useAgentStateStore.setState({
      launchBySession: {
        [TAB.sessionId]: { line: "claude", agent: "claude", spec: {} as never },
      },
    });
    const items = menu();
    expect(items).toContain("Edit agent");
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart" }));
    expect(tileActions.restart).toHaveBeenCalledWith(TAB.sessionId);
    expect(actions.onRestartTab).not.toHaveBeenCalled();
  });

  it("an agent that ended with no launch line to run again offers no Restart", () => {
    agent({ alive: false });
    expect(menu()).not.toContain("Restart");
  });

  it("a builtin agent has no Edit agent", () => {
    agent({ agentRevision: "builtin/claude@13" });
    expect(menu()).not.toContain("Edit agent");
  });
});

describe("a workspace tile's Open diff", () => {
  it("focuses the tile before it opens the diff", () => {
    agent({});
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open diff" }));
    expect(diff.calls).toEqual(["focus:w-1", "diff"]);
  });
});
