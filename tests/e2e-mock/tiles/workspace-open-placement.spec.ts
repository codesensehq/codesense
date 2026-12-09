// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY,
  docKey,
  docPath,
  longMarkdown,
  serveFiles,
  tabsOfCell,
} from "./fixtures/file-tiles";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Where a person's file open lands with tiles on and no tile of its own to take it: with no
 * workspace open, a new "Untitled ‹n›" opens with the file as its first tab, and a later open
 * joins it; with only a workspace on screen, the open joins that workspace as a tab beside its
 * terminal; and a link in a Markdown tab opens its target beside it. None falls back to the main
 * view, and none shows the bottom pane the first run left hidden: the person shows it.
 */

const GUIDE = docKey("guide.md");
const OTHER = docKey("other.md");
const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "other.md": longMarkdown("Other", "kettles", 10),
};
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const PANES = "/src/features/shell/lib/global-panes.ts";

/** The bottom pane, hidden by the first run's default, stays hidden through every open (no open
 *  shows it); the person shows it, as ⌘\\ does, to see what opened. */
async function showPaneAsThePersonDoes(page: Page) {
  const state = () =>
    page.evaluate(async (panes) => {
      const { globalPaneState } = await import(/* @vite-ignore */ panes);
      return globalPaneState("bottom") as string;
    }, PANES);
  expect(await state()).toBe("hidden");
  await page.evaluate(
    async ([panes, teamKey]) => {
      const { toggleGlobalPane } = await import(/* @vite-ignore */ panes);
      toggleGlobalPane("bottom", teamKey);
    },
    [PANES, TEAM_KEY] as const,
  );
  await expect.poll(state).toBe("shown");
}

/** Opens the file at `path` pinned, as a person's open from the palette does. */
const openFile = (page: Page, path: string) =>
  page.evaluate(
    async ([keys, teamKey, path]) => {
      const { openFileInTiles } = await import(/* @vite-ignore */ keys);
      return openFileInTiles(teamKey, path, undefined, { preview: false }) as boolean;
    },
    [STORES.keys, TEAM_KEY, path] as const,
  );

/** The team's open workspaces, by id and kind, and the active one. */
const workspaces = (page: Page) =>
  page.evaluate((teamKey) => {
    const s = window.__stores!.useViewerStore.getState();
    return {
      ids: (s.workspaces[teamKey] ?? []).map((w) => `${w.kind}:${w.id}`),
      active: s.activeWorkspace[teamKey] ?? null,
    };
  }, TEAM_KEY);

async function openApp(page: Page, files: Record<string, string> = FILES) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, files);
}

test("with no workspace open, a file open opens a new Untitled workspace holding it @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openApp(page);
  expect((await workspaces(page)).ids).toEqual([]);

  expect(await openFile(page, docPath("guide.md"))).toBe(true);
  const UNTITLED = "ws:untitled-1";
  await expect
    .poll(() => workspaces(page))
    .toEqual({ ids: [`named:${UNTITLED}`], active: UNTITLED });
  await expect
    .poll(() => tabsOfCell(page, UNTITLED))
    .toEqual({
      keys: [UNTITLED, GUIDE],
      active: GUIDE,
    });
  await showPaneAsThePersonDoes(page);
  await expect(page.getByText("Workspace: Untitled 1")).toBeVisible();
  await expect(page.getByText("Paragraph 1 about lanterns.")).toBeVisible({ timeout: 30_000 });

  // A second open joins it: no second Untitled.
  expect(await openFile(page, docPath("other.md"))).toBe(true);
  await expect
    .poll(() => tabsOfCell(page, UNTITLED))
    .toEqual({
      keys: [UNTITLED, GUIDE, OTHER],
      active: OTHER,
    });
  expect((await workspaces(page)).ids).toEqual([`named:${UNTITLED}`]);
  await expect(page.getByText("Paragraph 1 about kettles.")).toBeVisible();
});

test("with only a workspace on screen, a file open joins it beside its terminal @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openApp(page);
  const id = await page.evaluate(async (app) => {
    const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
    return (await newNamedWorkspace("codesense/docs:getting-started", { name: "Sprint" })) as
      | string
      | null;
  }, APP);
  expect(id).toBe("ws:sprint");
  await expect.poll(() => workspaces(page)).toEqual({ ids: ["named:ws:sprint"], active: id });

  expect(await openFile(page, docPath("guide.md"))).toBe(true);
  await expect.poll(() => tabsOfCell(page, id!)).toEqual({ keys: [id, GUIDE], active: GUIDE });
  expect((await workspaces(page)).ids).toEqual(["named:ws:sprint"]);
  await showPaneAsThePersonDoes(page);
  await expect(page.getByText("Paragraph 1 about lanterns.")).toBeVisible({ timeout: 30_000 });
});

test("a link in a Markdown tab opens its target as a tab of the same workspace @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openApp(page, {
    ...FILES,
    "guide.md": "# Guide\n\nSee [the other file](other.md) next.\n",
  });
  expect(await openFile(page, docPath("guide.md"))).toBe(true);
  const UNTITLED = "ws:untitled-1";
  await expect
    .poll(() => workspaces(page))
    .toEqual({ ids: [`named:${UNTITLED}`], active: UNTITLED });
  await showPaneAsThePersonDoes(page);
  await page.getByRole("link", { name: "the other file" }).click();
  await expect
    .poll(() => tabsOfCell(page, UNTITLED))
    .toEqual({
      keys: [UNTITLED, GUIDE, OTHER],
      active: OTHER,
    });
  expect((await workspaces(page)).ids).toEqual([`named:${UNTITLED}`]);
  await expect(page.getByText("Paragraph 1 about kettles.")).toBeVisible({ timeout: 30_000 });
});
