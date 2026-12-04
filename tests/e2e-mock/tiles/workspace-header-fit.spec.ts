// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A story workspace's header in the app with tiles on (`?tiles=on`), at 1100 px: as it narrows,
 * the needs chip gives up its width first, then the chain (down to "story lead"), then the title,
 * which keeps 160 px. The trigger is the header's fit, not the window's width.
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
 * sessions listed and the needs-you set holding one question from the story's lead (the host's
 * `needsYou` topic answered in the page, since the mock team has no story).
 */
async function openStoryWorkspace(page: Page, title: string) {
  // The host's set holds one question from a session of the story. Installed before the app
  // loads, as every subscriber to the topic reads the first answer.
  await page.addInitScript((session) => {
    let held: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => held,
      set: (internals) => {
        const invoke = internals.invoke.bind(internals);
        internals.invoke = async (cmd: string, args?: Record<string, unknown>) =>
          cmd === "live_hub_subscribe" && args?.topic === "needsYou"
            ? {
                topic: "needsYou",
                viewKey: args.viewKey,
                rev: 1,
                snapshot: [
                  {
                    id: "inbox:needs-1",
                    kind: "question",
                    session,
                    question: "pins per window or per group, and do they follow the team switch?",
                  },
                ],
              }
            : invoke(cmd, args);
        held = internals;
      },
    });
  }, ASKER);
  await page.goto("/?tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(
    async ([story, title]) => {
      const sessions = "/src/features/inbox/hooks/use-inbox-sessions.ts";
      const day = "/src/features/viewer/lib/story-workspace.test-util.ts";
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const { sampleDayRows } = await import(/* @vite-ignore */ day);
      const rows = sampleDayRows() as { story?: string; sessionId?: string; handle: string }[];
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
    [STORY, title] as const,
  );
  await expect(page.getByRole("toolbar", { name: "Workspace header" })).toBeVisible();
}

/** The widths of the parts that give way, and whether each is cut short. */
const parts = (page: Page) =>
  page.evaluate(() => {
    const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const part = (id: string) => {
      const el = at(id);
      return {
        width: el?.getBoundingClientRect().width ?? 0,
        cut: !!el && el.scrollWidth > el.clientWidth + 1,
      };
    };
    return {
      chip: part("workspace-header-needs-text"),
      chain: part("workspace-header-chain-up"),
      title: part("workspace-header-title"),
      lead: at("workspace-header-chain")?.textContent?.endsWith("story lead") ?? false,
    };
  });

test("as the header narrows it cuts the chip, then the chain, then the title @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await openStoryWorkspace(page, "Pins per window, kept across a reload and a team switch");
  await expect(page.getByTestId("workspace-header-needs")).toBeVisible();
  let cutChip = false;
  let cutChain = false;
  let cutTitle = false;
  for (const width of [1600, 1400, 1250, 1100, 1000, 900, 800]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const now = await parts(page);
    // A later part is cut only once every earlier part has given up all it can.
    if (now.chain.cut) expect(now.chip.width, `chip at ${width}`).toBeLessThan(2);
    if (now.title.cut) {
      expect(now.chip.width, `chip at ${width}`).toBeLessThan(2);
      expect(now.chain.width, `chain at ${width}`).toBeLessThan(2);
    }
    expect(now.title.width, `title at ${width}`).toBeGreaterThanOrEqual(159.5);
    expect(now.lead, `story lead at ${width}`).toBe(true);
    cutChip ||= now.chip.cut;
    cutChain ||= now.chain.cut;
    cutTitle ||= now.title.cut;
    if (width === 1100) expect(now.chip.cut, "the chip is cut at 1100 px").toBe(true);
  }
  // The widths walked through every stage.
  expect([cutChip, cutChain, cutTitle]).toEqual([true, true, true]);
});
