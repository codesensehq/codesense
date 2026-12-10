// SPDX-License-Identifier: MIT
import fs from "node:fs";

import { expect, test } from "./fixtures/terminal-renderer";

import { activeTeamKey } from "./fixtures/app-layout";
import { openRightPane } from "./fixtures/right-pane";

/**
 * The Inbox pinned in the right bar. Its page is mounted before the bar's body is placed, so its
 * frame is first seen with no area; it must still count as shown once placed, or the page's
 * first reads wait for ever and the bar sits on "Loading…". The mock serves the real Inbox page
 * (and the kit files it loads) as the team's inbox pane.
 */

const TEAM_KEY = "acme/widgets:default";
const INBOX = "inbox:acme/widgets";
const KIT = /^(chat\.js|chat\.css|kit\.js|kit-core\.js|kit\.css|tokens\.css)$/;

test("the Inbox in the right bar answers its page's reads @p1", async ({ page }) => {
  const html = fs
    .readFileSync("src/features/shell/right-pane/__fixtures__/inbox-pane.html", "utf8")
    .replace(
      "<head>",
      '<head><meta name="codesense:surface" content="inbox"><link rel="stylesheet" href="/kit/v1/tokens.css"><link rel="stylesheet" href="/kit/v1/kit.css"><script src="/kit/v1/kit.js"></script>',
    );
  expect((await page.request.put("/__mock-panes/default/inbox", { data: html })).status()).toBe(
    204,
  );
  await page.route("**/kit/v1/**", async (route) => {
    const name = new URL(route.request().url()).pathname.slice("/kit/v1/".length);
    if (!KIT.test(name)) return route.continue();
    await route.fulfill({
      contentType: name.endsWith("css") ? "text/css" : "text/javascript",
      body: fs.readFileSync(`src-tauri/src/http/routes/dashboard_kit/${name}`),
    });
  });
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(window.__stores?.useViewerStore.getState().stateLoaded)),
    )
    .toBe(true);
  await openRightPane(page);

  await page
    .getByRole("complementary", { name: "Pinned" })
    .locator(`[data-pin="${INBOX}"]`)
    .click();
  await expect(page.locator(`[data-tile-body="${INBOX}"]`)).toHaveAttribute(
    "data-tile-shown",
    "true",
  );

  // The page's first reads are answered, not held: they settle, whatever the mock holds to read.
  await expect
    .poll(
      async () => {
        const frame = page.frames().find((f) => f.url().includes("/inbox.html"));
        return frame?.evaluate(() =>
          Promise.race([
            (window as unknown as { codesense: { prefs(): Promise<unknown> } }).codesense
              .prefs()
              .then(
                () => "answered",
                () => "answered",
              ),
            new Promise<string>((resolve) => setTimeout(() => resolve("held"), 2_000)),
          ]),
        );
      },
      { timeout: 20_000 },
    )
    .toBe("answered");
});
