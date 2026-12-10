// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { TEAM_KEY, shownTree, docKey, serveFiles, serveHtmlFrames } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * An app's tile is one tile, `app:<scope>:…/<app>/<tile>`, however its page was opened: a layout
 * saved with the page's file key (`doc:` for a team's package, `docpath:` for a Private one, which
 * is what `tile_open file:` made of it) comes back as the app's tile, and two opens of one page are
 * one tab. Its tab reads the manifest's names, "Gmail Inbox", never the file, its extension or its
 * folder. ⋯ → Reload and ⌘R load the page again from the package.
 */

const MANIFEST = `app: gmail
title: Gmail
scope: private
tiles:
  - file: tiles/inbox.html
    title: Inbox
    actions: {}
`;
/** A Private package of the org, as the host lays it out (`apps::tile_key::private_key_of_path`). */
const PRIVATE = "/mock/.codesense/users/4242/scratch/orgs/codesense/docs/content";
const PRIVATE_PAGE = `${PRIVATE}/apps/gmail/tiles/inbox.html`;
const FROM_FILE = `docpath:${TEAM_KEY}/${PRIVATE_PAGE}`;
const PRIVATE_APP = "app:private:codesense/docs/gmail/inbox";
const IN_TEAM = docKey("apps/gmail/tiles/inbox.html");
const TEAM_APP = `app:team:${TEAM_KEY}/gmail/inbox`;

/** Answers the host's `resolve_app_tile` for both packages, and counts the asks. */
const serveAppTiles = (page: Page) =>
  page.evaluate(
    ([privateRoot, teamRoot, privateApp, teamApp]) => {
      type Internals = {
        invoke: (
          cmd: string,
          args?: Record<string, unknown>,
          options?: unknown,
        ) => Promise<unknown>;
      };
      const internals = (window as unknown as { __TAURI_INTERNALS__: Internals })
        .__TAURI_INTERNALS__;
      const invoke = internals.invoke.bind(internals);
      const roots: Record<string, string> = { [privateApp]: privateRoot, [teamApp]: teamRoot };
      internals.invoke = (cmd, args, options) => {
        const key = String(args?.key);
        if (cmd === "resolve_app_tile" && key in roots)
          return Promise.resolve({
            path: `${roots[key]}/apps/gmail/tiles/inbox.html`,
            contentRoot: roots[key],
            title: "Gmail Inbox",
          });
        return invoke(cmd, args, options);
      };
    },
    [
      PRIVATE,
      "/mock/.codesense/users/4242/codesense-docs/getting-started/content",
      PRIVATE_APP,
      TEAM_APP,
    ] as const,
  );

/** The app with the tiles on `tree`, the page drawn by `html`. */
async function open(page: Page, tree: Parameters<typeof writeLayout>[2], html: () => string) {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await serveHtmlFrames(page, () => html());
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, { "apps/gmail/app.yaml": MANIFEST, "apps/gmail/tiles/inbox.html": "" });
  await serveAppTiles(page);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, tree);
}

/** Every tile key the team's shown tree holds. */
const allKeys = async (page: Page) =>
  [...(await shownTree(page)).matchAll(/"id":"([^"]+)"/g)].map(([, key]) => key);

test("a layout saved with an app page's file keys comes back as its app tiles, named by the manifest @p0", async ({
  page,
}) => {
  await open(page, split("row", [leaf(IN_TEAM), leaf(FROM_FILE)]), () => "<h1>Inbox</h1>");

  await expect
    .poll(() => allKeys(page), { timeout: 30_000 })
    .toEqual(expect.arrayContaining([TEAM_APP, PRIVATE_APP]));
  expect(await allKeys(page)).not.toEqual(expect.arrayContaining([IN_TEAM]));
  expect(await allKeys(page)).not.toEqual(expect.arrayContaining([FROM_FILE]));
  for (const key of [TEAM_APP, PRIVATE_APP]) {
    const tab = page.locator(`[data-tile-tab="${key}"]`);
    await expect(tab).toContainText("Gmail Inbox", { timeout: 30_000 });
    const text = (await tab.innerText()) + ((await tab.getAttribute("title")) ?? "");
    expect(text).not.toMatch(/\.html|inbox\.|\/tiles|\/apps/i);
    await expect(tab.locator("[data-tile-tab-folder]")).toHaveCount(0);
  }
  // An app's tile shows no "team · org" source line over its frame.
  await expect(page.locator("[data-tile-source-line]")).toHaveCount(0);
});

test("the same app page opened by its file and by its app key is one tile @p0", async ({
  page,
}) => {
  await open(page, split("row", [leaf(PRIVATE_APP), leaf(FROM_FILE)]), () => "<h1>Inbox</h1>");

  await expect
    .poll(
      async () => (await allKeys(page)).filter((key) => key === PRIVATE_APP || key === FROM_FILE),
      {
        timeout: 30_000,
      },
    )
    .toEqual([PRIVATE_APP]);
  await expect(page.locator(`[data-tile-tab="${PRIVATE_APP}"]`)).toHaveCount(1);
});

test("⋯ → Reload and ⌘R load an app tile's page again from its package @p0", async ({ page }) => {
  let version = 1;
  await open(page, leaf(PRIVATE_APP), () => `<h1 id="v">Inbox v${version}</h1>`);
  const frame = page.frameLocator(
    `[data-tile-body][data-tile-shown="true"] iframe[src*="/apps/gmail/tiles/inbox.html"]`,
  );
  await expect(frame.locator("#v")).toHaveText("Inbox v1", { timeout: 30_000 });

  // The package's page changed on disk: Reload shows it.
  version = 2;
  await page.getByRole("button", { name: "More for Gmail Inbox" }).click();
  await page.getByRole("menuitem", { name: /Reload/ }).click();
  await expect(frame.locator("#v")).toHaveText("Inbox v2", { timeout: 30_000 });

  // ⌘R in the focused tile's page does the same.
  version = 3;
  await frame.locator("#v").click();
  const mac = await page.evaluate(() => navigator.platform.startsWith("Mac"));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+r`);
  await expect(frame.locator("#v")).toHaveText("Inbox v3", { timeout: 30_000 });
});
