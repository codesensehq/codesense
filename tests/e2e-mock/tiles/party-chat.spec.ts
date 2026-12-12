// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { runShortcut } from "./fixtures/run-shortcut";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A story workspace's party chat with tiles on (`?tiles=on`): ⌥⌘G and the header's ⋯ "Open Party"
 * open the story room's Party tab once an agent has joined it. Before one has, ⌥⌘G says so in a
 * toast, and the ⋯ item is dimmed with the same sentence, and stays put when chosen.
 */

// The agents world's team, and a story workspace opened in it.
const TEAM_KEY = "acme/widgets:default";
const STORY_WS = "story:431";
const ROOM = "story:431";
const NO_MEMBER = "No agent has joined this workspace’s party chat yet.";

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** Sets the sessions the header and ⌥⌘G read: none, or a live agent on the story in its room. */
const seat = (page: Page, joined: boolean) =>
  page.evaluate(async (joined) => {
    const { useInboxSessionsStore } = (await import(
      "/src/features/inbox/hooks/use-inbox-sessions.ts" as string
    )) as typeof import("@/features/inbox/hooks/use-inbox-sessions");
    useInboxSessionsStore.setState({
      sessions: joined
        ? [
            {
              sessionId: "sess-431-dev",
              handle: "dev-431",
              displayName: "Dev",
              state: "running",
              launchedBy: null,
              unread: 0,
              oldestUnreadAt: null,
              story: "431",
              chatWorkspaceId: "story:431",
            },
          ]
        : [],
    });
  }, joined);

/** Opens the app with the story's workspace as the only tile, and active. */
async function openStory(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(
    ([teamKey, storyWs]) => {
      const store = window.__stores!.useViewerStore;
      store.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            { id: storyWs, kind: "story", storyId: "431", name: "431", cwd: "" } as never,
          ],
        },
      }));
    },
    [TEAM_KEY, STORY_WS] as const,
  );
  await holdLayout(page, TEAM_KEY);
  await page.evaluate(
    ([teamKey, ws, tree]) => {
      const store = window.__stores!.useViewerStore.getState();
      store.switchWorkspace(teamKey, ws);
      store.commitForegroundTileTree(teamKey, tree as never, { gesture: "tile.open" });
    },
    [TEAM_KEY, STORY_WS, leaf(STORY_WS)] as const,
  );
  await expect(
    page.locator(`[data-tile-frame="${STORY_WS}"]`).getByTestId("workspace-header-name"),
  ).toHaveText("431");
}

const partyTab = (page: Page) => page.locator(`[data-tile-tab="party:${ROOM}"]:visible`);

test("before an agent joins, ⌥⌘G says why and the ⋯ Open Party item is dimmed with it @p0", async ({
  page,
}) => {
  await openStory(page);
  await seat(page, false);

  await runShortcut(page, "viewer.open-group-chat");
  await expect(page.getByText(NO_MEMBER)).toBeVisible();
  await expect(partyTab(page)).toHaveCount(0);

  await page.getByTestId("workspace-header-more").click();
  const item = page.getByTestId("workspace-header-party-chat");
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toContainText(NO_MEMBER);
  await expect(item).toHaveAccessibleDescription(NO_MEMBER);
  // Chosen from the keys (a pointer won't press an `aria-disabled` item), it does nothing and the
  // menu stays open on it.
  await item.focus();
  await page.keyboard.press("Enter");
  await expect(item).toBeVisible();
  await expect(partyTab(page)).toHaveCount(0);
});

test("once an agent joins, ⌥⌘G and the ⋯ Open Party item open the story room's Party tab @p0", async ({
  page,
}) => {
  await openStory(page);
  await seat(page, true);

  await runShortcut(page, "viewer.open-group-chat");
  await expect(partyTab(page)).toHaveCount(1);
  await expect(partyTab(page).getByRole("tab")).toHaveAttribute("aria-selected", "true");

  // Close it, then the ⋯ item opens it again.
  await page
    .getByTestId("tile-tab-bar")
    .filter({ has: partyTab(page) })
    .getByRole("button", { name: /^Close / })
    .click();
  await expect(partyTab(page)).toHaveCount(0);
  await page.getByTestId("workspace-header-more").click();
  const item = page.getByTestId("workspace-header-party-chat");
  await expect(item).not.toHaveAttribute("aria-disabled", "true");
  await item.click();
  await expect(partyTab(page)).toHaveCount(1);
});
