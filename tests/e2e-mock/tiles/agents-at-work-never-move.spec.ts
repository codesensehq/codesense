// SPDX-License-Identifier: MIT
// Agents at work in the person's tiles, in the app (D53): an agent driving a tile they see shows
// a pointer with its face and name there, and an agent in a tile behind another tab shows its
// face on that tab's pill. While the person types, two agents acting in visible tiles move none of
// it: not their focus, their tab, their scroll or their workspace. The agents' steps are played
// into presence as the engine's action events arrive.
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import {
  docKey,
  longMarkdown,
  openFileTiles,
  shownFrame,
  STORES,
  TEAM_KEY,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

const A = docKey("presence/alpha.md");
const B = docKey("presence/beta.md");
const SIDE = docKey("presence/side.md");
const FILES = {
  "presence/alpha.md": longMarkdown("Alpha", "alpha"),
  "presence/beta.md": longMarkdown("Beta", "beta"),
  "presence/side.md": longMarkdown("Side", "side"),
};
const PRESENCE = "/src/features/presence/lib/presence-store.ts";
const ROSTER = "/src/features/viewer/lib/agent-list-projection.ts";
const CONTROL = "/src/features/presence/lib/presence-control.ts";
const MIRA = { agent: "Mira", session: "presence-tab-1", handle: "team/mira" };
const BO = { agent: "Bo", session: "presence-tab-2", handle: "team/bo" };

/** Alpha and Beta as tabs of one tile, Alpha shown, beside a Side tile. */
async function open(page: Page) {
  await skipForemanLanding(page);
  await openFileTiles(page, split("row", [leaf(A), leaf(SIDE)]), FILES);
  await page.evaluate(
    async ([path, teamKey, cell, keys]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ path);
      type Tabs = { keys: string[]; active: string };
      useTileCellTabs
        .getState()
        .update(teamKey, (byCell: Map<string, Tabs>) =>
          new Map(byCell).set(cell, { keys, active: cell }),
        );
    },
    [STORES.cells, TEAM_KEY, A, [A, B]] as const,
  );
  await expect(shownFrame(page, A).getByRole("tab", { name: "beta.md" })).toBeVisible();
}

/** Mira's and Bo's session rows, as the roster lists running agents (kept while it refreshes). */
const listAgents = (page: Page) =>
  page.evaluate(
    async ([path, agents]) => {
      const { useAgentListProjectionStore } = await import(/* @vite-ignore */ path);
      const rows = (useAgentListProjectionStore.getState().sessions ?? []) as Array<{
        sessionId?: string;
      }>;
      const missing = agents.filter((a) => !rows.some((r) => r.sessionId === a.session));
      if (missing.length === 0) return;
      useAgentListProjectionStore.setState({
        sessions: [
          ...rows,
          ...missing.map((a) => ({
            handle: a.handle,
            sessionId: a.session,
            displayName: a.agent,
            effectiveStatus: "running",
            avatar: null,
            agentRevision: null,
            needsYouKind: null,
            launcher: null,
            startedWith: "Tidy the offsite notes",
            alive: true,
          })),
        ],
      });
    },
    [ROSTER, [MIRA, BO]] as const,
  );
  // The person lets them use their apps: only a present agent draws a cursor.
  await page.evaluate(
    async ([path, agents]) => {
      const { applyPresentSnapshot } = await import(/* @vite-ignore */ path);
      applyPresentSnapshot({
        byRole: Object.fromEntries(
          agents.map((a) => [a.handle, { present: true, hidden: false }]),
        ),
      });
    },
    [CONTROL, [MIRA, BO]] as const,
  );

/** One driver step of `agent` on `tile`, at `rect` in the tile's frame. */
const step = (
  page: Page,
  agent: { agent: string; session: string },
  tile: string,
  rect: { x: number; y: number; w: number; h: number },
) =>
  page.evaluate(
    async ([path, by, tile, rect]) => {
      const { usePresenceStore } = await import(/* @vite-ignore */ path);
      usePresenceStore.getState().apply({
        kind: "view-action",
        phase: "step",
        tile,
        what: "click",
        why: "Checking the agenda",
        target: { ref: "e7", role: "button", name: "Agenda" },
        rect,
        by: { agent: by.agent, session: by.session },
        at: Date.now(),
      });
    },
    [PRESENCE, agent, tile, rect] as const,
  );

/** Every scroll position in the window: the page's and each scrolled element's. */
const scrolls = (page: Page) =>
  page.evaluate(() =>
    [document.scrollingElement!, ...document.querySelectorAll("*")]
      .filter((el) => el.scrollTop !== 0 || el.scrollLeft !== 0)
      .map((el) => `${el.tagName}.${el.className}:${el.scrollTop},${el.scrollLeft}`),
  );

/** An agent's cursor, in the one layer over the window (it travels between tiles and its home). */
const cursor = (page: Page, _cell: string, agent: { session: string }) =>
  page.locator(`.cs-agent-float [data-agent-cursor="${agent.session}"]`);

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("a driving agent's pointer shows its face and name at its target, and stays, resting, when it stops @p1", async ({
  page,
}) => {
  await expect(async () => {
    await listAgents(page);
    await step(page, MIRA, A, { x: 120, y: 90, w: 140, h: 22 });
    await expect(cursor(page, A, MIRA)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(cursor(page, A, MIRA)).toHaveText("Mira");
  // It stopped driving: online, the pointer never goes; it rests, quieter (D69).
  await expect(cursor(page, A, MIRA)).toHaveAttribute("data-agent-parked", "", { timeout: 5_000 });
  await expect(cursor(page, A, MIRA)).toBeVisible();
});

test("while the person types, two agents acting move nothing: no focus, tab, scroll or workspace @p0", async ({
  page,
}) => {
  await expect(async () => {
    await listAgents(page);
    await step(page, MIRA, A, { x: 120, y: 90, w: 140, h: 22 });
    await expect(cursor(page, A, MIRA)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  const scrolled = await scrolls(page);
  const team = await activeTeamKey(page);

  // The person opens the palette and types, while Mira works in Alpha (in view, off view, and in
  // Beta behind it) and Bo works in Side.
  await page.evaluate(() => window.__stores!.useUiStore.getState().setCommandPaletteOpen(true));
  const field = page.getByRole("combobox").first();
  await expect(field).toBeFocused();
  const words = "find the offsite notes";
  for (const [i, ch] of [...words].entries()) {
    await page.keyboard.type(ch);
    if (i % 4 === 0) await step(page, MIRA, A, { x: 60 + i * 10, y: 40 + i * 40, w: 90, h: 20 });
    if (i % 3 === 0) await step(page, BO, SIDE, { x: 40, y: 30 + i * 10, w: 90, h: 20 });
  }
  await expect(cursor(page, SIDE, BO)).toBeVisible();
  await step(page, MIRA, B, { x: 30, y: 30, w: 90, h: 20 });
  await step(page, BO, SIDE, { x: 40, y: 60, w: 90, h: 20 });

  await expect(field).toBeFocused();
  await expect(field).toHaveValue(words);
  // Beta stayed behind its tab: Mira's face rides on its pill; Alpha is still the shown tab.
  const tabs = shownFrame(page, A);
  await expect(tabs.getByRole("tab", { name: "alpha.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    tabs.locator(`[data-tile-tab="${B}"] [data-agent-pill="${MIRA.session}"]`),
  ).toBeVisible();
  expect(await scrolls(page)).toEqual(scrolled);
  expect(await activeTeamKey(page)).toBe(team);
});
