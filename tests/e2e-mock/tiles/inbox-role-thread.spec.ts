// SPDX-License-Identifier: MIT
import fs from "node:fs";

import { expect, test } from "./fixtures/terminal-renderer";

import { activeTeamKey } from "./fixtures/app-layout";
import { openRightPane } from "./fixtures/right-pane";

/**
 * The Inbox pinned in the right bar, on a role's thread. A conversation with the session that
 * holds a role is the role's: it shares one thread with what was sent to the role. The thread's
 * header names the holder, or says no one holds the role and messages will wait, and the reply
 * goes to the role. The mock serves the real Inbox page as the team's inbox pane.
 */

const TEAM_KEY = "acme/widgets:default";
const INBOX = "inbox:acme/widgets";
const KIT = /^(chat\.js|chat\.css|kit\.js|kit-core\.js|kit\.css|tokens\.css)$/;

async function openInbox(page: import("@playwright/test").Page, search: string) {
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
  await page.goto(`/?agents=team&tiles=on${search}`);
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await openRightPane(page);
  await page
    .getByRole("complementary", { name: "Pinned" })
    .locator(`[data-pin="${INBOX}"]`)
    .click();
  await expect(page.locator(`[data-tile-body="${INBOX}"]`)).toHaveAttribute(
    "data-tile-shown",
    "true",
  );
  const frame = page.frameLocator(`[data-tile-body="${INBOX}"] iframe`);
  await expect(frame.locator("#conversations .ib-row").first()).toBeVisible({
    timeout: 20_000,
  });
  return frame;
}

test("a holder's conversation joins the role's thread, which replies to the role @p1", async ({
  page,
}) => {
  const frame = await openInbox(page, "&rolemail=1");
  const rows = frame.locator(".ib-row");
  // The reviewer's note and the message to the role are one thread: #reviewer.
  await expect(rows.filter({ hasText: "#reviewer" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "Cross-check token refresh" })).toHaveCount(0);
  await rows.filter({ hasText: "#reviewer" }).click();
  await expect(frame.locator("#thread-meta")).toContainText("Cross-check token refresh holds it");
  await expect(
    frame.locator("#log").getByText("The digest job hits the same expired-token path."),
  ).toBeVisible();
  await expect(
    frame.locator("#log").getByText("Please review the retry fix when it lands."),
  ).toBeVisible();
  await expect(frame.locator("#recipient")).toHaveText("#reviewer");
});

test("a role no one holds says its messages will wait @p1", async ({ page }) => {
  const frame = await openInbox(page, "");
  await frame.locator(".ib-row").filter({ hasText: "#triage" }).click();
  await expect(frame.locator("#thread-meta")).toContainText(
    "no one right now · messages will wait",
  );
  await expect(frame.locator("#recipient")).toHaveText("#triage");
});
