// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A terminal in a tile group (`?tiles=on`): + New tab's Terminal opens a running shell as a tab of
 * the group, also in a team's group whose active workspace is not open; a terminal opened with a
 * name shows it on its tab; and a shell tab whose session is gone shows Ended with Restart and
 * Close, never a blank body under its session id.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const INBOX = "inbox:acme/widgets";
const TREE: SavedNode = split("row", [leaf(CONTENT_WS), leaf(INBOX)]);
const STORE = "/src/shared/stores/viewer-store.ts";
const CELLS = "/src/shared/stores/tile-cell-tabs.ts";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";

const tile = (page: Page, key: string) => page.locator(`[data-tile-body="${key}"]`).first();
/** The inbox group's tabs, by key. */
const tabKeys = (page: Page) =>
  page
    .locator('[data-tile-tab]:has([role="tab"]:visible)')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tileTab ?? ""));
const shellKeys = async (page: Page) =>
  (await tabKeys(page)).filter((key) => key.startsWith("shell-"));

async function openGroup(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on&persist=session");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = window.__stores?.useViewerStore.getState();
        return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, TREE);
  await expect(tile(page, INBOX)).toBeVisible();
}

const pickTerminal = async (page: Page) => {
  await tile(page, INBOX).getByRole("button", { name: "New tab", exact: true }).first().click();
  await page.locator('[data-new-tab-row="Terminal"]').click();
};

test("+ New tab's Terminal opens a shell as a tab of the group @p0", async ({ page }) => {
  await openGroup(page);
  await pickTerminal(page);
  await expect.poll(async () => (await shellKeys(page)).length).toBeGreaterThan(0);
  const [shell] = await shellKeys(page);
  await expect(page.locator(`[data-focus-pane="${shell}"] .xterm`).first()).toBeVisible();
});

test("+ New tab's Terminal opens a shell when the team's active workspace is not open @p0", async ({
  page,
}) => {
  await openGroup(page);
  // A group outside any workspace: the one the team names active is not among its open ones.
  await page.evaluate(
    async ([store, team]) => {
      const { useViewerStore } = await import(/* @vite-ignore */ store);
      useViewerStore.setState((s: { activeWorkspace: Record<string, string> }) => ({
        activeWorkspace: { ...s.activeWorkspace, [team]: "closed-workspace" },
      }));
    },
    [STORE, TEAM_KEY] as const,
  );
  await pickTerminal(page);
  await expect.poll(async () => (await shellKeys(page)).length).toBeGreaterThan(0);
  const [shell] = await shellKeys(page);
  await expect(page.locator(`[data-focus-pane="${shell}"] .xterm`).first()).toBeVisible();
});

test("a terminal opened with a name shows it on its tab, not its session id @p0", async ({
  page,
}) => {
  await openGroup(page);
  const session = await page.evaluate(
    async ([store, tiles, team, ws]) => {
      const { createTerminalTab, useViewerStore } = await import(/* @vite-ignore */ store);
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const tab = createTerminalTab();
      await useViewerStore
        .getState()
        .addTerminalTab(team, { ...tab, name: "Trevor's terminal" }, ws);
      openTerminalInTile(
        team,
        { kind: "shell", tabId: tab.sessionId },
        { cell: "inbox:acme/widgets" },
        null,
      );
      return tab.sessionId as string;
    },
    [STORE, TILES, TEAM_KEY, CONTENT_WS] as const,
  );
  const tab = page.locator(`[data-tile-tab="${session}"] [role="tab"]:visible`);
  await expect(tab).toContainText("Trevor's terminal");
  await expect(tab).not.toContainText("shell-");
  // Outside the tile tab bar (a status line, the Workspaces list, the pinned edge) only the tab
  // face names it.
  const named = await page.evaluate(
    async ([module, team, key]) => {
      const { tileNameOf } = await import(/* @vite-ignore */ module);
      return tileNameOf(team, key) as string;
    },
    ["/src/features/viewer/lib/tile-key-actions.ts", TEAM_KEY, session] as const,
  );
  expect(named).toBe("Trevor's terminal");
});

test("a shell tab whose session is gone shows Ended with Restart and Close @p0", async ({
  page,
}) => {
  await openGroup(page);
  // A tab the tile keeps for a session no workspace holds: an exited shell dropped from its layout.
  const gone = "shell-mcp-gone";
  await page.evaluate(
    async ([cells, team, key]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ cells);
      useTileCellTabs
        .getState()
        .update(team, (c: Map<string, { keys: string[]; active: string }>) => {
          const next = new Map(c);
          const held = next.get("inbox:acme/widgets") ?? {
            keys: ["inbox:acme/widgets"],
            active: "",
          };
          next.set("inbox:acme/widgets", { keys: [...held.keys, key], active: key });
          return next;
        });
    },
    [CELLS, TEAM_KEY, gone] as const,
  );
  const tab = page.locator(`[data-tile-tab="${gone}"] [role="tab"]:visible`);
  await expect(tab).toBeVisible();
  await expect(tab).not.toContainText("shell-mcp");
  const bar = page.getByTestId("ended-shell-body");
  await expect(bar).toBeVisible();
  await expect(bar.getByTestId("terminal-ended-restart")).toBeVisible();
  await expect(bar.getByTestId("terminal-ended-close")).toBeVisible();

  // Restart: a new shell in the same group, and the ended tab goes.
  await bar.getByTestId("terminal-ended-restart").click();
  await expect.poll(async () => (await tabKeys(page)).includes(gone)).toBe(false);
  await expect.poll(async () => (await shellKeys(page)).length).toBeGreaterThan(0);
});
