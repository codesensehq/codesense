// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A folder workspace's Party (`?tiles=on`): its header is the plain group header, with no Party chip
 * (only a story's header has one), so Party chat opens from ⌥⌘G. Once a live session's room is the workspace's, the key opens the room
 * as a Party tab among the workspace cell's own tabs, its composer focused. Pressed again it
 * selects that tab: never a second one.
 */

// The agents world's team, whose active workspace is the team's content folder.
const TEAM_KEY = "acme/widgets:default";

/** An open workspace's row in the left nav's Workspaces list. */
const openRow = (page: Page) =>
  page
    .getByTestId("workspaces-list")
    .locator("visible=true")
    .locator('[data-workspace-row][data-state="open"]')
    .first();

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** Puts a live session in the active workspace's room, as the session binding reads its tab's
 *  workspace, and returns that room. */
const seatInActiveRoom = (page: Page) =>
  page.evaluate(async (teamKey) => {
    const s = window.__stores!.useViewerStore.getState();
    const ws = s.workspaces[teamKey]!.find((w) => w.id === s.activeWorkspace[teamKey])!;
    const { chatIdForWorkspace } = (await import(
      "/src/features/workspace-chat/lib/workspace-chat-id.ts" as string
    )) as typeof import("@/features/workspace-chat/lib/workspace-chat-id");
    const { useInboxSessionsStore } = (await import(
      "/src/features/inbox/hooks/use-inbox-sessions.ts" as string
    )) as typeof import("@/features/inbox/hooks/use-inbox-sessions");
    const room = chatIdForWorkspace(ws)!;
    useInboxSessionsStore.setState({
      sessions: [
        {
          sessionId: "sess-manager",
          handle: "manager",
          displayName: "Manager",
          state: "running",
          launchedBy: null,
          unread: 0,
          oldestUnreadAt: null,
          chatWorkspaceId: room,
        },
      ],
    });
    return { room, workspaceId: ws.id, kind: ws.kind };
  }, TEAM_KEY);

test("a folder workspace's header is its plain group header, with no Party chip; ⌥⌘G opens its room among the cell's tabs, then focuses it @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await expect(openRow(page)).toBeVisible();
  // Its header is the plain group header: name, the group's controls and ×, no Party chip.
  await expect(page.getByTestId("workspace-header")).toHaveCount(1);

  const { room, kind } = await seatInActiveRoom(page);
  expect(kind).toBe("generic");
  expect(room).toMatch(/^generic:\//);
  // Still no Party chip in its header: the room is one key away.
  await expect(page.getByTestId("workspace-header-party")).toHaveCount(0);

  const shell = page.locator('[data-tile-tab="demo-shell"]:visible').getByRole("tab");
  await shell.focus();
  await page.keyboard.press("ControlOrMeta+Alt+KeyG");
  const partyTab = page.locator(`[data-tile-tab="party:${room}"]:visible`);
  await expect(partyTab).toHaveCount(1);
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  // It sits in the workspace cell's own tab bar, beside the workspace's terminals.
  const bar = page.getByRole("tablist").filter({ has: partyTab });
  await expect(bar.locator('[data-tile-tab="demo-shell"]')).toHaveCount(1);
  // The room's composer takes the keys.
  const composer = page.locator(
    `[data-tile-body="party:${room}"][data-tile-shown="true"] textarea[aria-label="Compose message"]`,
  );
  await expect(composer).toBeFocused();

  // Away to a terminal and back: the same tab is focused, never a second.
  await bar.locator('[data-tile-tab="demo-shell"]').getByRole("tab").click();
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("ControlOrMeta+Alt+KeyG");
  await expect(partyTab).toHaveCount(1);
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(composer).toBeFocused();
});

test("a workspace tile's + New tab menu opens its Party room as a tab @p0", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await expect(openRow(page)).toBeVisible();

  const shellTab = page.locator('[data-tile-tab="demo-shell"]:visible');
  const bar = page.getByRole("tablist").filter({ has: shellTab });
  const plus = page.getByRole("button", { name: "New tab" }).first();

  // + opens the menu every tile has: Terminal first-class with ⌘T, Party dimmed with no agent in.
  await plus.click();
  const menu = page.locator("[data-tile-new-tab-menu]");
  await expect(menu.locator('[data-new-tab-row="Terminal"]')).toBeVisible();
  await expect(menu.locator('[data-new-tab-row="Party"]')).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  const { room } = await seatInActiveRoom(page);
  await plus.click();
  const party = menu.locator('[data-new-tab-row="Party"]');
  await expect(party).not.toHaveAttribute("aria-disabled", "true");
  await expect(party).toContainText("G");
  await party.click();

  const partyTab = page.locator(`[data-tile-tab="party:${room}"]:visible`);
  await expect(partyTab).toHaveCount(1);
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(bar.locator('[data-tile-tab="demo-shell"]')).toHaveCount(1);
  await expect(
    page.locator(
      `[data-tile-body="party:${room}"][data-tile-shown="true"] textarea[aria-label="Compose message"]`,
    ),
  ).toBeFocused();
});
