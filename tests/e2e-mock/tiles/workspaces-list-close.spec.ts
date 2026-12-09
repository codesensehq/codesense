// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, slotShowsInItsProject } from "./fixtures/app-layout";

slotShowsInItsProject(test);

/**
 * Closing an open workspace from its row's ⋯ menu in the Workspaces list, with tiles on
 * (`?tiles=on`), closes its tiles only: the story's agents keep running. No terminal close or kill
 * reaches the backend, the story's sessions keep their ids, and the other open workspaces keep
 * their jump numbers.
 */

// The agents world's team, and its story workspace with five sessions.
const TEAM_KEY = "acme/widgets:default";
const STORY = "BUG-142";
const STORE = "/src/shared/stores/viewer-store.ts";
// Every IPC that ends or closes a terminal.
const ENDING = [
  "terminal_close_tab",
  "terminal_close_workspace",
  "terminal_kill_tab",
  "kill_session",
  "end_unowned_terminal_session",
];

/** The story workspace's sessions, shown and hidden, whether it is open or closed. */
const storySessions = (page: Page) =>
  page.evaluate(
    async ([store, teamKey, id]) => {
      const { selectWorkspaceTabs, selectHiddenTerminalTabs } = await import(
        /* @vite-ignore */ store
      );
      const s = window.__stores!.useViewerStore.getState();
      return [
        ...selectWorkspaceTabs(s, teamKey, id),
        ...selectHiddenTerminalTabs(s, teamKey, id),
      ].map((tab: { sessionId: string }) => tab.sessionId);
    },
    [STORE, TEAM_KEY, STORY] as const,
  );

const openIds = (page: Page) =>
  page.evaluate(
    (teamKey) =>
      (window.__stores!.useViewerStore.getState().workspaces[teamKey] ?? []).map(
        (w: { id: string }) => w.id,
      ),
    TEAM_KEY,
  );

/** Each open row's jump number, by workspace. */
const jumpSlots = (page: Page) =>
  page
    .getByTestId("workspaces-list")
    .locator("visible=true")
    .locator("[data-workspace-row]:has([data-jump-slot])")
    .evaluateAll((els) =>
      Object.fromEntries(
        els.map((el) => [
          el.getAttribute("data-workspace-row"),
          el.querySelector("[data-jump-slot]")!.getAttribute("data-jump-slot"),
        ]),
      ),
    );

async function openList(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

test("closing a story's row from its ⋯ menu ends no agent and keeps its sessions @p0", async ({
  page,
}) => {
  const list = await openList(page);
  const row = list.locator(`[data-workspace-row="${STORY}"]`);
  await expect(row).toHaveAttribute("data-state", "open");
  await expect(row.locator("[data-jump-slot]")).toHaveCount(1);
  const slotsBefore = await jumpSlots(page);
  const before = await storySessions(page);
  expect(before.length).toBeGreaterThan(0);

  await page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => unknown };
      __closeIpc: string[];
    };
    w.__closeIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      w.__closeIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });

  await row.hover();
  await row.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: /^Close/ }).click();
  await expect.poll(() => openIds(page)).not.toContain(STORY);

  const ipc = await page.evaluate(() => (window as unknown as { __closeIpc: string[] }).__closeIpc);
  expect(ipc.filter((cmd) => ENDING.includes(cmd))).toEqual([]);
  expect(await storySessions(page)).toEqual(before);
  // The other open workspaces keep their numbers.
  const { [STORY]: _closed, ...others } = slotsBefore;
  expect(Object.keys(others).length).toBeGreaterThan(0);
  await expect.poll(() => jumpSlots(page)).toEqual(others);
});
