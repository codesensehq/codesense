// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * Clicking a running agent takes you to the workspace its session names, never into the current
 * one (`?agents=team&tiles=on`). With workspace A showing, an agent of B is shown in B with its
 * tab selected, and the same when B is saved and closed. The click runs the rows' own handler
 * on the agent's roster row: the mock roster places agents by its fixed projection, so the nav
 * would not list the agent under a workspace made here.
 */

// The agents world's team, and one of its running story agents.
const TEAM_KEY = "acme/widgets:default";
const AGENT = "sess-notify-spec";

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

const activeWorkspace = (page: Page) =>
  page.evaluate(
    (team) => window.__stores!.useViewerStore.getState().activeWorkspace[team],
    TEAM_KEY,
  );

/** Where the agent's tab is: its workspace, and whether it is that workspace's selected tab. */
const agentTab = (page: Page, agent: string = AGENT) =>
  page.evaluate(
    async ([team, sid]) => {
      const m = await import("/src/shared/stores/viewer-store.ts");
      const s = m.useViewerStore.getState();
      const at = m.findTabLocationBySessionId(m.selectTerminalTabIndex(s), sid);
      if (!at || at.teamKey !== team) return null;
      return {
        workspaceId: at.workspaceId,
        selected: m.selectActiveTerminalTab(s, team, at.workspaceId) === sid,
      };
    },
    [TEAM_KEY, agent] as const,
  );

/** Two named workspaces, A and B, with the agent's tab moved into B, then A shown. */
async function agentInB(page: Page): Promise<{ a: string; b: string }> {
  return page.evaluate(
    async ([team, sid]) => {
      const app = await import("/src/features/viewer/lib/named-workspaces-app.ts");
      const store = window.__stores!.useViewerStore;
      const b = (await app.newNamedWorkspace(team, { name: "Bravo" }))!;
      await store.getState().adoptTerminalSession(team, sid, b);
      const a = (await app.newNamedWorkspace(team, { name: "Alpha" }))!;
      return { a, b };
    },
    [TEAM_KEY, AGENT] as const,
  );
}

/** Clicks the agent: the handler an agent row in the left nav runs, on its roster row. */
async function clickAgent(page: Page, agent: string = AGENT) {
  await page.evaluate(
    async ([team, sid]) => {
      const { useAgentListProjectionStore } =
        await import("/src/features/viewer/lib/agent-list-projection.ts");
      const { showAgent } = await import("/src/features/viewer/lib/show-agent.ts");
      const row = (useAgentListProjectionStore.getState().sessions ?? []).find(
        (r) => r.sessionId === sid,
      );
      if (!row) throw new Error(`no roster row for ${sid}`);
      await showAgent(row, { teamKey: team });
    },
    [TEAM_KEY, agent] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  // Saved workspaces kept in memory: the mock backend has no store for them.
  await page.evaluate(async () => {
    const records = await import("/src/shared/stores/named-workspaces.ts");
    records.setNamedWorkspacesPersistence({
      list: async () => [],
      put: async () => {},
      delete: async () => {},
    });
  });
});

test("with A showing, clicking an agent of B shows B with its tab selected @p0", async ({
  page,
}) => {
  const { a, b } = await agentInB(page);
  await expect.poll(() => activeWorkspace(page)).toBe(a);
  await expect.poll(() => agentTab(page)).toEqual({ workspaceId: b, selected: true });
  await clickAgent(page);
  await expect.poll(() => activeWorkspace(page)).toBe(b);
  await expect.poll(() => agentTab(page)).toEqual({ workspaceId: b, selected: true });
});

test("with A showing, clicking an agent of a saved and closed B opens B with its tab selected @p1", async ({
  page,
}) => {
  const { a, b } = await agentInB(page);
  await page.evaluate(
    async ([team, b]) => {
      const records = await import("/src/shared/stores/named-workspaces.ts");
      const app = await import("/src/features/viewer/lib/named-workspaces-app.ts");
      await records.saveNamedWorkspace(b);
      await app.closeNamedWorkspaceTile(team, b);
    },
    [TEAM_KEY, b] as const,
  );
  await expect.poll(() => activeWorkspace(page)).toBe(a);
  await clickAgent(page);
  await expect.poll(() => activeWorkspace(page)).toBe(b);
  await expect.poll(() => agentTab(page)).toEqual({ workspaceId: b, selected: true });
  await expect
    .poll(() =>
      page.evaluate(async (b) => {
        const records = await import("/src/shared/stores/named-workspaces.ts");
        return records.namedWorkspaceById(b)?.open;
      }, b),
    )
    .toBe(true);
});

test("clicking an agent started outside any workspace adopts it into a new Untitled workspace, and a second click keeps it there @p1", async ({
  page,
}) => {
  // A running agent whose session names no workspace of its own.
  const HAND = "sess-docs-sweep";
  await clickAgent(page, HAND);
  await expect.poll(() => activeWorkspace(page)).toMatch(/^ws:untitled-\d+$/);
  const untitled = (await activeWorkspace(page))!;
  await expect.poll(() => agentTab(page, HAND)).toEqual({ workspaceId: untitled, selected: true });
  // The session records the adoption, so its room is the workspace's.
  await expect
    .poll(() =>
      page.evaluate(async (sid) => {
        const { dashboardListSessions } = await import("/src/tauri/commands.ts");
        return (await dashboardListSessions()).find((r) => r.sessionId === sid)?.chatWorkspaceId;
      }, HAND),
    )
    .toBe(untitled);

  // From another workspace, the next click goes back to the same one.
  const other = await page.evaluate(async (team) => {
    const app = await import("/src/features/viewer/lib/named-workspaces-app.ts");
    return (await app.newNamedWorkspace(team, { name: "Alpha" }))!;
  }, TEAM_KEY);
  await expect.poll(() => activeWorkspace(page)).toBe(other);
  await clickAgent(page, HAND);
  await expect.poll(() => activeWorkspace(page)).toBe(untitled);
  await expect.poll(() => agentTab(page, HAND)).toEqual({ workspaceId: untitled, selected: true });
});
