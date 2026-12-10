// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { flipKey } from "./fixtures/flip-key";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  // Main as the slot on every engine, as the internal build has it.
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

/**
 * ⌘I with main as the workspace slot flips the agent where the keyboard is: an agent tile in main,
 * the active agent tab of a workspace main shows, and the active agent tab of a workspace the
 * bottom shows while another workspace is active in main.
 */

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const KEY = `agent:${ORG}:default/scout`;
const WORLD = "/?agents=team&tiles=on&worker=1";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";

const openAgent = (page: Page, target: Record<string, unknown>) =>
  page.evaluate(
    async ([tiles, sessions, teamKey, org, target]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const ref = { kind: "agent", org, team: "default", name: "scout" };
      const rows = useInboxSessionsStore.getState().sessions;
      return openTerminalInTile(teamKey, ref, target, rows) as { status: string; key?: string };
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, target] as const,
  );

const tile = (page: Page) => page.locator(`[data-tile-body="${KEY}"]`);

async function expectView(page: Page, view: "chat" | "cli") {
  // The tile bar's flip shows the other view's icon and says which view the tile shows.
  await expect(
    page
      .getByTestId("tile-tab-bar")
      .filter({ has: page.locator(`[data-tile-tab="${KEY}"]`) })
      .locator('[data-testid^="chat-cli-flip-"]'),
  ).toHaveAttribute("data-view", view);
  const composer = tile(page).getByPlaceholder("Message Scout");
  if (view === "chat") await expect(composer).toBeVisible();
  else await expect(composer).toBeHidden();
}

test("an agent in a tile of main flips Chat and CLI with ⌘I @p0", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  expect(await openAgent(page, { beside: CONTENT_WS, axis: "row", side: "after" })).toEqual({
    status: "opened",
    key: KEY,
  });
  await expect(tile(page)).toHaveCount(1);
  await expectView(page, "chat");

  await tile(page).locator(`[data-tile-tab="${KEY}"]`).first().click();
  await flipKey(page);
  await expectView(page, "cli");
  // From inside the agent's terminal, where a person types.
  await tile(page).locator(".xterm").first().click();
  await flipKey(page);
  await expectView(page, "chat");
});

// A story workspace whose active tab is a hand-started agent's: ⌘I flips the workspace's own tab.
const HAND_WS = "BUG-151";
const HAND_TAB = "sess-notify-hand";

test("an agent that is a workspace's active tab in main flips Chat and CLI with ⌘I @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  // The team's layout lands a moment after boot, and a workspace activated on it opens beside the
  // tiles already there, which leaves it too narrow to show its later tabs. Wait for the layout,
  // then minimize the group beside the workspace, so it has main to itself.
  await expect
    .poll(() =>
      page.evaluate(
        (teamKey) => window.__stores!.useViewerStore.getState().foregroundLayout[teamKey] != null,
        TEAM_KEY,
      ),
    )
    .toBe(true);
  await page.evaluate(
    ([teamKey, id]) =>
      window.__stores!.useViewerStore.getState().activateTrayWorkspace(teamKey, id),
    [TEAM_KEY, HAND_WS] as const,
  );
  // – is the group header's, in the frame that draws the zsh tab's bar (SV-TW-331).
  await page
    .locator("[data-tile-frame]")
    .filter({ has: page.getByRole("tab", { name: "zsh" }) })
    .last()
    .getByRole("button", { name: "Minimize tile group" })
    .click();
  await page.getByRole("tab", { name: /^remote codese/ }).click();
  // The tab bar's flip: data-view is the view the tab shows.
  const flip = page.getByTestId(`chat-cli-flip-${HAND_TAB}`);
  // A hand-started agent the app hasn't seen working opens on its CLI.
  await expect(flip).toHaveAttribute("data-view", "cli");
  // From inside the agent's terminal, where a person types.
  await page.locator(`[data-terminal-session-id="${HAND_TAB}"] .xterm`).first().click();

  await flipKey(page);
  await expect(flip).toHaveAttribute("data-view", "chat");
  await flipKey(page);
  await expect(flip).toHaveAttribute("data-view", "cli");
});

test("an agent that is the active tab of the workspace the bottom shows flips Chat and CLI with ⌘I @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  expect(
    await page.evaluate(
      ([teamKey, id]) => {
        const areas = window.__slotAreas!;
        return areas.sendWorkspaceToArea(areas.workspaceScopeOf(teamKey, id)!, "bottom");
      },
      [TEAM_KEY, HAND_WS] as const,
    ),
  ).toBe(true);
  const bottom = page.locator("[data-tile-area='bottom']");
  await bottom.getByRole("tab", { name: /^remote codese/ }).click();
  // The tab bar's flip: data-view is the view the tab shows.
  const flip = page.getByTestId(`chat-cli-flip-${HAND_TAB}`);
  await expect(flip).toHaveAttribute("data-view", "cli");
  await bottom.locator(`[data-terminal-session-id="${HAND_TAB}"] .xterm`).first().click();

  await flipKey(page);
  await expect(flip).toHaveAttribute("data-view", "chat");
  // The chat's composer takes the keyboard, in the workspace's tile there.
  await expect(bottom.getByPlaceholder("Message Claude")).toBeFocused();
  await flipKey(page);
  await expect(flip).toHaveAttribute("data-view", "cli");
});
