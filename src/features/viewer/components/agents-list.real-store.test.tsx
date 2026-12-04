// SPDX-License-Identifier: MIT
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@/test-utils";

import type { AgentSessionRow } from "@/tauri/commands";
import { seedAgentListFixture } from "../lib/agent-list-test-fixture";
import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { AgentsList } from "./agents-list";
import { useViewerStore } from "@/shared/stores/viewer-store";

/**
 * The dock with tiles on reads the saved team state past, never writes it, on the real viewer
 * store (`agents-list.test.tsx` mocks the store and spies its setters). The store holds a saved
 * By team arrange, a hidden team, a team focus and a team fold; rendering with tiles on shows
 * By status with every team's agents, and the store keeps all four. Tiles off reads them again.
 */

let tilesOn: boolean | null = true;
vi.mock("@/features/shell/lib/use-tiles-flag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/shell/lib/use-tiles-flag")>()),
  useTilesFlag: () => tilesOn,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  dashboardListSessions: () => Promise.resolve([]),
  agentListRefresh: () => Promise.resolve(),
  wvListRoster: () => Promise.resolve([]),
  listRunOutcomes: () => Promise.resolve([]),
  wvRosterForSession: () => Promise.resolve(null),
  agentReadRoles: () => Promise.resolve({ roles: [] }),
  rolesList: () => Promise.resolve([]),
  agentsList: () => Promise.resolve([]),
  agentReadSessions: () => Promise.resolve([]),
}));

const HOME = "team-1";
const OTHER = "acme:ops";

function session(handle: string): AgentSessionRow {
  return {
    handle,
    sessionId: `sid-${handle}`,
    kind: "dashboard-launched",
    alive: true,
    backgrounded: false,
    startedWith: null,
    startedAtMs: null,
    launcher: null,
    lastOutputMs: null,
  };
}

beforeAll(() => {
  // The list is virtual: give its scroll area a height so its rows are drawn.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const height = this.classList.contains("ag-scroll") ? 4000 : 40;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: height,
      right: 300,
      width: 300,
      height,
    } as DOMRect;
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("ag-scroll") ? 4000 : 40;
    },
  });
});

beforeEach(() => {
  tilesOn = true;
  seedAgentListFixture(
    [session("lead"), session("elsewhere")],
    new Map([
      ["sid-lead", { teamKey: HOME }],
      ["sid-elsewhere", { teamKey: OTHER }],
    ]),
  );
  // By status draws the projection's status order: both agents sit in the Other group.
  useAgentListProjectionStore.setState((state) => ({
    statusReferences: state.references.map((ref, order) => ({ ...ref, order, statusGroup: 3 })),
  }));
  useViewerStore.setState((state) => ({
    persistedStateRestored: true,
    terminalLayout: { ...state.terminalLayout, hydrated: true },
    openedTeams: [HOME, OTHER],
    agentsPaneArrange: "teams",
    agentsPaneHiddenTeams: [OTHER],
    agentsPaneTeamFocusRestore: { teamKey: HOME, hidden: [] },
    agentsPaneFolds: { [`#team-fold:${OTHER}`]: true },
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const saved = () => {
  const s = useViewerStore.getState();
  return {
    arrange: s.agentsPaneArrange,
    hidden: s.agentsPaneHiddenTeams,
    focus: s.agentsPaneTeamFocusRestore,
    folds: s.agentsPaneFolds,
  };
};

describe("the dock on the real viewer store", () => {
  it("reads a saved team arrange, hidden team, focus and fold as By status and writes none of them", async () => {
    const before = saved();
    const { rerender, container } = render(<AgentsList teamKey={HOME} visible />);
    await waitFor(() =>
      expect(container.querySelector('[data-agent-handle="elsewhere"]')).not.toBeNull(),
    );
    expect(container.querySelector('[data-agent-handle="lead"]')).not.toBeNull();
    expect(screen.queryAllByTestId("agents-team-group")).toHaveLength(0);
    expect(container.querySelectorAll(".ag-status-head").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("agents-hidden-teams")).toBeNull();
    expect(saved()).toEqual(before);

    // The no-match clear action clears the search and filters, not the saved teams.
    fireEvent.change(screen.getByLabelText("Find agents"), { target: { value: "nowhere-at-all" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
    expect(screen.getByLabelText("Find agents")).toHaveValue("");
    expect(saved()).toEqual(before);

    // Tiles off reads the same saved values again: By team, the other team hidden.
    tilesOn = false;
    rerender(<AgentsList teamKey={HOME} visible />);
    await waitFor(() =>
      expect(container.querySelector('[data-agent-handle="elsewhere"]')).toBeNull(),
    );
    expect(container.querySelector('[data-agent-handle="lead"]')).not.toBeNull();
    expect(saved()).toEqual(before);
  });
});
