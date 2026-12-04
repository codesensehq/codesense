// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A folder workspace's Party (`?tiles=on`): once a live session's room is the workspace's, the
 * header (drawn with its name before anyone joins) shows Party, and a click opens the room as a
 * Party tab among the workspace cell's own tabs, its composer focused. A second click selects
 * that tab: never a second one.
 */

// The agents world's team, whose active workspace is the team's content folder.
const TEAM_KEY = "acme/widgets:default";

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

test("a folder workspace's Party opens its room among the cell's tabs, then focuses it @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await expect(page.getByTestId("workspace-header-title")).toBeVisible();
  await expect(page.getByTestId("workspace-header-party")).toHaveCount(0);

  const { room, kind } = await seatInActiveRoom(page);
  expect(kind).toBe("generic");
  expect(room).toMatch(/^generic:\//);
  const party = page.getByTestId("workspace-header-party");
  await expect(party).toBeVisible();
  await expect(party).toHaveAttribute("aria-pressed", "false");

  await party.click();
  const partyTab = page.locator(`[data-tile-tab="party:${room}"]:visible`);
  await expect(partyTab).toHaveCount(1);
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  // It sits in the workspace cell's own tab bar, beside the workspace's terminals.
  const bar = page.getByRole("tablist").filter({ has: partyTab });
  await expect(bar.locator('[data-tile-tab="demo-shell"]')).toHaveCount(1);
  await expect(party).toHaveAttribute("aria-pressed", "true");
  // The room's composer takes the keys.
  const composer = page.locator(
    `[data-tile-body="party:${room}"][data-tile-shown="true"] textarea[aria-label="Compose message"]`,
  );
  await expect(composer).toBeFocused();

  // Away to a terminal and back: the same tab is focused, never a second.
  await bar.locator('[data-tile-tab="demo-shell"]').getByRole("tab").click();
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "false");
  await party.click();
  await expect(partyTab).toHaveCount(1);
  await expect(partyTab.getByRole("tab")).toHaveAttribute("aria-selected", "true");
  await expect(composer).toBeFocused();
});
