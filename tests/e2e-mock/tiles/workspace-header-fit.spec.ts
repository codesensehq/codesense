// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A story workspace's header in the app with tiles on (`?tiles=on`), from 700 down to 360 px wide: the
 * name truncates first, and Party, ⋯, minimize, maximize and close never drop.
 */

const STORY = "431";
// A session of story 431 in the 14:02 day (its lead's worker).
const ASKER = "_worker/acme/delivery/story-431";

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/**
 * Opens story 431's workspace in the active team as the active workspace, with the 14:02 day's
 * sessions listed.
 */
async function openStoryWorkspace(page: Page, title: string) {
  await page.goto("/?tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(
    async ([story, title, asker]) => {
      const sessions = "/src/features/inbox/hooks/use-inbox-sessions.ts";
      const day = "/src/features/viewer/lib/story-workspace.test-util.ts";
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const { sampleDayRows } = await import(/* @vite-ignore */ day);
      const rows = (
        sampleDayRows() as { story?: string; sessionId?: string; handle: string }[]
      ).map((r) => (r.handle === asker ? { ...r, chatWorkspaceId: `story:${story}` } : r));
      useInboxSessionsStore.setState({ sessions: rows, load: async () => {} });
      const stores = window.__stores!;
      const { activeOrgSlug, activeTeamName } = stores.useOrgStore.getState();
      const teamKey = `${activeOrgSlug}:${activeTeamName}`;
      const id = `story:${story}`;
      stores.useViewerStore.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            { id, kind: "story", storyId: story, storyTitle: title, name: title, cwd: "" } as never,
          ],
        },
        activeWorkspace: { ...s.activeWorkspace, [teamKey]: id },
      }));
      stores.useViewerStore.getState().setTerminalVisible(true);
    },
    [STORY, title, ASKER] as const,
  );
  await expect(page.getByRole("toolbar", { name: "Workspace header" })).toBeVisible();
}

const CONTROLS = [
  "workspace-header-party",
  "workspace-header-more",
  "workspace-header-minimize",
  "workspace-header-maximize",
  "workspace-header-close",
];

/** The header's box, the name's width and whether it is cut, and each control's box. */
const measure = (page: Page) =>
  page.evaluate((ids) => {
    const box = (id: string) => {
      const r = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
      return r ? { left: r.left, right: r.right, width: r.width } : null;
    };
    const name = document.querySelector<HTMLElement>('[data-testid="workspace-header-name"]');
    return {
      header: box("workspace-header")!,
      name: {
        width: name?.getBoundingClientRect().width ?? 0,
        cut: !!name && name.scrollWidth > name.clientWidth + 1,
      },
      controls: Object.fromEntries(ids.map((id) => [id, box(id)])),
    };
  }, CONTROLS);

test("as the header narrows the name truncates and no button drops @p0", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await openStoryWorkspace(page, "Pins per window, kept across a reload and a team switch");
  let cutName = false;
  // The header's own width is what the fit follows, so it is set directly: the window's panes
  // decide how much of the window the header gets.
  for (const width of [900, 700, 600, 500, 400, 360]) {
    await page.evaluate((w) => {
      const header = document.querySelector<HTMLElement>('[data-testid="workspace-header"]');
      header!.style.width = `${w}px`;
    }, width);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const now = await measure(page);
    for (const id of CONTROLS) {
      const box = now.controls[id];
      expect(box, `${id} at ${width}`).not.toBeNull();
      expect(box!.width, `${id} width at ${width}`).toBeGreaterThan(8);
      expect(box!.right, `${id} inside the header at ${width}`).toBeLessThanOrEqual(
        now.header.right + 1,
      );
      expect(box!.left, `${id} on screen at ${width}`).toBeGreaterThanOrEqual(0);
    }
    cutName ||= now.name.cut;
  }
  expect(cutName, "the name is cut at the narrowest").toBe(true);
});
