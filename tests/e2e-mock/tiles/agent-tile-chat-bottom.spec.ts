// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

/**
 * An agent's chat in a tile of main keeps its composer, and the hint line under it, at the foot of
 * the tile body: through a window resize and while the activity row above the composer changes.
 */

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SESSION = "sess-team-scout";
const KEY = `agent:${ORG}:default/scout`;
const WORLD = "/?agents=team&tiles=on&worker=1";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";
// The composer's own bottom padding (9 px) is the whole gap when the chat sits at the foot.
const SLACK = 12;

const tile = (page: Page) => page.locator(`[data-tile-body="${KEY}"]`);

/** Px between the tile body's bottom edge and the composer's hint line's. */
const gapBelowHint = (page: Page) =>
  tile(page).evaluate((body) => {
    const hint = body.querySelector(".ibx-comp-keys");
    if (!hint) return Number.NaN;
    return body.getBoundingClientRect().bottom - hint.getBoundingClientRect().bottom;
  });

const expectAtFoot = async (page: Page) => {
  await expect(tile(page).getByPlaceholder("Message Scout")).toBeVisible();
  await expect.poll(() => gapBelowHint(page)).toBeGreaterThanOrEqual(0);
  await expect.poll(() => gapBelowHint(page)).toBeLessThanOrEqual(SLACK);
};

/** A permission ask on the worker in the host's needs-you set, or none: the activity row changes. */
const setNeeds = (page: Page, on: boolean) =>
  page.evaluate(
    ([session, org, on]) => {
      const set = (
        window as unknown as {
          __mockNeedsYou: { put(row: unknown): void; remove(id: string): void };
        }
      ).__mockNeedsYou;
      const id = `agent:${session}:permission`;
      if (on) set.put({ id, kind: "permission", session, org, team: "default", workItem: null });
      else set.remove(id);
    },
    [SESSION, ORG, on] as const,
  );

test("a main tile's chat keeps its composer at the tile's foot through resizes and activity changes @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 1300 });
  await page.goto(WORLD);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  await page.evaluate(
    async ([tiles, sessions, teamKey, org, beside]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const ref = { kind: "agent", org, team: "default", name: "scout" };
      const rows = useInboxSessionsStore.getState().sessions;
      openTerminalInTile(teamKey, ref, { beside, axis: "row", side: "after" }, rows);
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, CONTENT_WS] as const,
  );
  await expectAtFoot(page);

  for (const size of [
    { width: 1300, height: 1250 },
    { width: 1600, height: 1500 },
    { width: 1200, height: 1350 },
  ]) {
    await page.setViewportSize(size);
    await expectAtFoot(page);
  }

  await setNeeds(page, true);
  await expect(tile(page).getByTestId("agent-activity-row")).toHaveAttribute(
    "data-state",
    "input-needed",
  );
  await expectAtFoot(page);
  await setNeeds(page, false);
  await expect(tile(page).getByTestId("agent-activity-row")).toHaveAttribute(
    "data-state",
    "working",
  );
  await expectAtFoot(page);
  await page.setViewportSize({ width: 1500, height: 1260 });
  await expectAtFoot(page);
  // A terminal taller than its tile (a refit still on its way after a resize) is under the chat:
  // revealing a part of it must not scroll the chat out of place.
  await tile(page).evaluate((body) => {
    const probe = document.createElement("div");
    probe.style.cssText = "height:900px;width:10px";
    body.querySelector(".ibx-split-term")!.appendChild(probe);
    probe.scrollIntoView({ block: "end" });
  });
  await expectAtFoot(page);
});
