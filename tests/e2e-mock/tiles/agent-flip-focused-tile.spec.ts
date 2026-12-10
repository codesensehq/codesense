// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { flipKey } from "./fixtures/flip-key";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * ⌘I with two agents in tiles flips the focused tile's agent and no other, whichever of the two
 * holds the keyboard.
 */

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const WORLD = "/?agents=team&tiles=on&worker=2";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";
const CONTEXT = "/src/shared/hooks/use-active-workspace-context.ts";

const SCOUT = { name: "scout", session: "sess-team-scout" };
const LARK = { name: "lark", session: "sess-team-lark" };
type Agent = typeof SCOUT;

const keyOf = (a: Agent) => `agent:${ORG}:default/${a.name}`;
const tile = (page: Page, a: Agent) => page.locator(`[data-tile-body="${keyOf(a)}"]`);
/** Whether the tile shows its chat: its bar's flip says so, or, in a bar too narrow for the flip,
 *  its ⋯ row names the CLI. */
async function chatChecked(page: Page, a: Agent) {
  const bar = page
    .getByTestId("tile-tab-bar")
    .filter({ has: page.locator(`[data-tile-tab="${keyOf(a)}"]`) });
  const flip = page.getByTestId(`chat-cli-flip-${a.session}`);
  if ((await flip.count()) > 0) return (await flip.getAttribute("data-view")) === "chat";
  await bar.getByRole("button", { name: /^More for/ }).click();
  const other = await page
    .getByRole("menu")
    .locator("[data-agent-view-row]")
    .getAttribute("data-agent-view-row");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return other === "cli";
}

const openAgent = (page: Page, a: Agent, target: Record<string, unknown>) =>
  page.evaluate(
    async ([tiles, sessions, teamKey, org, name, target]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const ref = { kind: "agent", org, team: "default", name };
      const rows = useInboxSessionsStore.getState().sessions;
      return openTerminalInTile(teamKey, ref, target, rows) as { status: string };
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, a.name, target] as const,
  );

const viewOf = async (page: Page, a: Agent) => ((await chatChecked(page, a)) ? "chat" : "cli");

test("⌘I flips only the focused agent tile @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
  expect(await openAgent(page, SCOUT, { beside: CONTENT_WS, axis: "row", side: "after" })).toEqual(
    expect.objectContaining({ status: "opened" }),
  );
  expect(await openAgent(page, LARK, { beside: keyOf(SCOUT), axis: "row", side: "after" })).toEqual(
    expect.objectContaining({ status: "opened" }),
  );
  await expect(tile(page, SCOUT)).toHaveCount(1);
  await expect(tile(page, LARK)).toHaveCount(1);
  const other = (a: Agent) => (a === SCOUT ? LARK : SCOUT);
  const places = {
    tab: (a: Agent) =>
      tile(page, a)
        .locator(`[data-tile-tab="${keyOf(a)}"]`)
        .first()
        .click(),
    // Where a person types: the chat's composer, or the agent's terminal.
    // A click inside the tile's body away from any control.
    body: (a: Agent) => tile(page, a).click({ position: { x: 40, y: 120 } }),
    input: async (a: Agent) => {
      const composer = tile(page, a).getByPlaceholder(/^Message /);
      if (await composer.isVisible()) await composer.click();
      else await tile(page, a).locator(".xterm").first().click();
    },
  };

  for (const place of ["tab", "input", "body"] as const)
    for (const a of [LARK, SCOUT, LARK]) {
      const flipped = (await viewOf(page, a)) === "chat" ? "cli" : "chat";
      const untouched = await viewOf(page, other(a));
      await places[place](a);
      await flipKey(page);
      await expect.poll(() => viewOf(page, a)).toBe(flipped);
      expect(await viewOf(page, other(a))).toBe(untouched);
    }
});

test("⌘I flips a focused agent tile with no workspace focused, and back @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
  expect(await openAgent(page, SCOUT, { beside: CONTENT_WS, axis: "row", side: "after" })).toEqual(
    expect.objectContaining({ status: "opened" }),
  );
  await expect(tile(page, SCOUT)).toHaveCount(1);
  // No workspace is focused: the agent's tile is the team's, in no workspace.
  await page.evaluate((teamKey) => {
    window.__stores!.useViewerStore.setState((s) => ({
      activeWorkspace: { ...s.activeWorkspace, [teamKey]: "" },
    }));
  }, TEAM_KEY);
  await expect
    .poll(() =>
      page.evaluate(
        async ([path, teamKey]) =>
          (await import(/* @vite-ignore */ path)).focusedWorkspaceOf(
            window.__stores!.useViewerStore.getState(),
            teamKey,
          ),
        [CONTEXT, TEAM_KEY] as const,
      ),
    )
    .toBeNull();

  const start = await viewOf(page, SCOUT);
  const other = start === "chat" ? "cli" : "chat";
  await tile(page, SCOUT)
    .locator(`[data-tile-tab="${keyOf(SCOUT)}"]`)
    .first()
    .click();
  await flipKey(page);
  await expect.poll(() => viewOf(page, SCOUT)).toBe(other);
  await flipKey(page);
  await expect.poll(() => viewOf(page, SCOUT)).toBe(start);
});
