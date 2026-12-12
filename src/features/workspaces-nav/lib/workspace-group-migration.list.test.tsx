// SPDX-License-Identifier: MIT
/**
 * The old groups move into the tree per team, from the mounted Workspaces list: a team whose
 * groups are read after the list mounted moves when they are read, once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, render, waitFor } from "@/test-utils";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/features/shell/components/tile-host-mount", () => ({ useTilesFlag: () => true }));
vi.mock("@/features/viewer/hooks/use-waiting-set", async (original) => ({
  ...(await original<typeof import("@/features/viewer/hooks/use-waiting-set")>()),
  useWaitingItems: () => [],
  useWaitingSessions: () => new Set(),
}));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("@/features/viewer/lib/agent-list-projection", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/agent-list-projection")>()),
  useAgentListNodes: () => [],
}));
vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  peekWorkspaceLayout: vi.fn(async () => ({ tree: null, tabs: new Map(), minimized: [] })),
}));

import { WorkspacesList } from "@/features/workspaces-nav/components/workspaces-list";
import { TEAM, seedStrip, shellWs } from "@/features/viewer/components/test-utils/open-work-strip";
import { namedWorkspaceRows, resetNamedWorkspacesForTests } from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { loadLegacyGroups, resetLegacyGroupsForTests } from "./legacy-groups";

// The window's repo's part of the Workspaces tree, holding every workspace.
const PART = { query: "", current: true, holds: () => true };
// A second team of the same context repo ("acme"), so it shares the list's tree.
const TEAM_B = "acme:web";

beforeEach(() => {
  resetNamedWorkspacesForTests();
  resetLegacyGroupsForTests();
  useViewerStore.setState({ workspaceParentsByRepo: {}, workspaceParentsMigrated: {} });
});
afterEach(() => {
  resetLegacyGroupsForTests();
  useViewerStore.setState({ workspaceParentsByRepo: {}, workspaceParentsMigrated: {} });
});

const parentsOf = () => useViewerStore.getState().workspaceParentsByRepo.acme ?? {};
const namedCalled = (name: string) => namedWorkspaceRows().filter((r) => r.name === name);

describe("the old groups move into the tree per team", () => {
  it("moves a team whose groups load after the list mounted when they load, once", async () => {
    const [a, b, c] = [shellWs("checkout"), shellWs("payments"), shellWs("research")];
    seedStrip([a, b, c]);
    loadLegacyGroups({ [TEAM]: [{ id: "g1", name: "Checkout", workspaceIds: [a.id, b.id] }] });
    render(<WorkspacesList teamKey={TEAM} part={PART} />);

    await waitFor(() =>
      expect(useViewerStore.getState().workspaceParentsMigrated).toEqual({ [TEAM]: true }),
    );
    const checkout = namedCalled("Checkout")[0];
    expect(parentsOf()).toEqual({ [a.id]: checkout.id, [b.id]: checkout.id });
    // Team B's groups were not read: it is not flagged, so nothing of it is lost.
    expect(useViewerStore.getState().workspaceParentsMigrated[TEAM_B]).toBeUndefined();

    act(() =>
      loadLegacyGroups({ [TEAM_B]: [{ id: "g2", name: "Research", workspaceIds: [c.id] }] }),
    );
    await waitFor(() =>
      expect(useViewerStore.getState().workspaceParentsMigrated).toEqual({
        [TEAM]: true,
        [TEAM_B]: true,
      }),
    );
    const research = namedCalled("Research");
    expect(research).toHaveLength(1);
    expect(parentsOf()).toEqual({
      [a.id]: checkout.id,
      [b.id]: checkout.id,
      [c.id]: research[0].id,
    });

    // Loading again, or reading the whole state, moves nothing twice.
    act(() =>
      loadLegacyGroups({ [TEAM_B]: [{ id: "g2", name: "Research", workspaceIds: [c.id] }] }, true),
    );
    await act(async () => {});
    expect(namedCalled("Research")).toHaveLength(1);
    expect(namedCalled("Checkout")).toHaveLength(1);
  });
});
