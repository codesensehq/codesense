// SPDX-License-Identifier: MIT
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { evaluateRetried } from "./evaluate";
import type { SavedNode } from "./tile-host";

/**
 * The app's own team layouts with tiles on (`?tiles=on`), as the mock's group store holds them:
 * hold a team's layout in the window, then write its file as another writer would.
 */

type GroupsWindow = Window & {
  __mockGroups: {
    write: (teamKey: string, root: unknown) => Promise<void>;
    rev: (teamKey: string) => Promise<number>;
    liveIn: (tileKey: string, label: string, number: number) => void;
    showIn: (teamKey: string, label: string, number: number) => Promise<unknown>;
    agentOpen: (
      teamKey: string,
      open: { ref: string; caller: string | null; agent: string },
    ) => Promise<string>;
  };
};

/** Makes the window hold `teamKey`'s layout, so it watches the team's layout file, and shows the
 *  terminal section, where the tile host draws. */
export async function holdLayout(page: Page, teamKey: string) {
  await page.evaluate((teamKey) => {
    const viewer = window.__stores!.useViewerStore.getState();
    viewer.setForegroundPreset(teamKey, "columns");
    viewer.setTerminalVisible(true);
  }, teamKey);
  // Every layout save from the window has landed, so none lands on top of a later write.
  await evaluateRetried(
    page,
    async (client) => {
      await (await import(/* @vite-ignore */ client)).flushGroupCommits();
    },
    "/src/shared/stores/layout-store-client.ts",
  );
}

/** Writes `root` to the team's layout file as another writer (an agent) would. */
export const writeLayout = (page: Page, teamKey: string, root: SavedNode) =>
  page.evaluate(
    ([teamKey, root]) => (window as unknown as GroupsWindow).__mockGroups.write(teamKey, root),
    [teamKey, root] as const,
  );

/** An agent's `tile_open` of `ref` on the team's layout file, as the host would run it: the tile is
 *  written as a store delta and the window hears `tiles:agent-opened` (or `tiles:pin-first`).
 *  `caller` is the agent's own tile key, when it has one shown. Resolves to where it landed. */
export const agentOpen = (
  page: Page,
  teamKey: string,
  open: { ref: string; caller: string | null; agent: string },
) =>
  page.evaluate(
    ([teamKey, open]) => (window as unknown as GroupsWindow).__mockGroups.agentOpen(teamKey, open),
    [teamKey, open] as const,
  );

/** The active team's key, `org:team`. */
export const activeTeamKey = (page: Page) =>
  page.evaluate(() => {
    const { activeOrgSlug, activeTeamName } = window.__stores?.useOrgStore.getState() ?? {};
    return `${activeOrgSlug}:${activeTeamName}`;
  });

/** The revision of the team's layout file: every write and every commit moves it. */
export const layoutRev = (page: Page, teamKey: string) =>
  page.evaluate((teamKey) => (window as unknown as GroupsWindow).__mockGroups.rev(teamKey), teamKey);

/** Puts `tileKey`'s live body in the window `label`, numbered `number`, as the registry would. */
export const liveIn = (page: Page, tileKey: string, label: string, number: number) =>
  page.evaluate(
    ([tileKey, label, number]) =>
      (window as unknown as GroupsWindow).__mockGroups.liveIn(tileKey, label, number),
    [tileKey, label, number] as const,
  );

/** Shows `teamKey`'s layout file in the window `label`, numbered `number`, then asks this window
 *  to show it too through `group_show`; resolves to that reply. */
export const showAgain = (page: Page, teamKey: string, label: string, number: number) =>
  page.evaluate(
    async ([teamKey, label, number]) => {
      const file = await (window as unknown as GroupsWindow).__mockGroups.showIn(
        teamKey,
        label,
        number,
      );
      const runtime = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
        .__TAURI_INTERNALS__;
      return runtime.invoke("group_show", file);
    },
    [teamKey, label, number] as const,
  );

type Invoke = (command: string, args: unknown) => Promise<unknown>;

/** The project that runs the shared tiles specs again with the bottom slot's setting seeded. */
export const SLOT_PROJECT = "tiles-bottom-slot-chromium";

/** The bottom slot, once it shows. */
const slotOf = (page: Page) => page.locator('[data-workspace-slot="bottom"]');

/** Whether the bottom of the window is the workspace slot (`tilesBottomSlot`, read at boot). The
 *  slot turns on after boot reads the setting, so in the slot's project this waits for it to show
 *  rather than reading the layout before it lands; elsewhere nothing seeds it. */
export async function bottomSlotOn(page: Page): Promise<boolean> {
  if (test.info().project.name === SLOT_PROJECT) {
    await expect(slotOf(page)).toBeVisible();
    return true;
  }
  return page.evaluate(
    () => window.__stores?.useViewerStore.getState().terminalLayout.bottomSlot === true,
  );
}

/** In the slot's project, each of the spec's tests must have run with the slot showing: a seed
 *  that stopped working would otherwise pass them in the classic layout. */
export function slotShowsInItsProject(t: {
  afterEach(fn: (args: { page: Page }, info: TestInfo) => Promise<void>): void;
}) {
  t.afterEach(async ({ page }, info) => {
    if (info.project.name === SLOT_PROJECT && info.status === "passed")
      await expect(slotOf(page), "the bottom slot's project ran with the slot on").toBeVisible();
  });
}

/** Whether main's content area is the workspace slot (`tilesMainWorkspace`, read at boot; it needs
 *  the bottom slot). */
export const mainSlotOn = (page: Page) =>
  page.evaluate(() => {
    const layout = window.__stores?.useViewerStore.getState().terminalLayout;
    return layout?.bottomSlot === true && layout.mainSlot === true;
  });

/** Gives the tiles the window's height: the CLI's Full screen, or, as the bottom slot (which has
 *  no full screen), the slot at main's floor. In main's slot the tiles already fill main. */
export async function tilesFillWindow(page: Page) {
  if (await mainSlotOn(page)) return;
  if (await bottomSlotOn(page))
    await page.evaluate(() => window.__stores!.useViewerStore.getState().setTerminalSplitRatio(0.1));
  else await page.getByRole("button", { name: "Full screen" }).click();
}

/** Starts the app where a start landed before the Foreman workspace (the docs README, its team
 *  active), for a spec about something else: the mock's `mock.foremanLanding` knob. The Foreman
 *  workspace is still made; the Foreman's own specs never set this, so its landing stays tested. */
export const skipForemanLanding = (page: Page) =>
  page.addInitScript(() => window.localStorage.setItem("mock.foremanLanding", "off"));

/** The mock's profile principal: its user id (`MOCK_USER` in src/app/mock/fixtures.ts). */
const MOCK_PRINCIPAL = "4242";

/**
 * The left nav opens on Context, whose tree draws the `[data-filepath]` file rows, for a spec
 * that reads them. The nav's own default is Workspaces. This seeds the saved view, before the
 * profile loads and for the mock's profile, unless the page already chose one.
 */
export const navOnContext = (page: Page) =>
  page.addInitScript((principal) => {
    const key = "codesense.left-nav-view";
    if (window.localStorage.getItem(key) === null)
      window.localStorage.setItem(key, JSON.stringify({ "": "context", [principal]: "context" }));
  }, MOCK_PRINCIPAL);
