// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * A file merged on the team's remote but not on this Mac yet opens read-only from the remote
 * (D74): a page's openFile of it shows the file under a plain note that says where it is from,
 * a page rendered in a sandboxed frame. A file the remote lacks too still says not-found.
 */

const CONTENT = "/mock-ctx/default/content";

async function openFile(page: Page, path: string) {
  return page.evaluate(
    async ([docPath, path]) => {
      const { HTML_BRIDGE_ALLOWLIST } =
        await import("/src/features/dashboard/components/html-bridge.ts");
      try {
        return await HTML_BRIDGE_ALLOWLIST.openFile!({ path }, { docPath } as never);
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
    [`${CONTENT}/inbox.html`, path] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/");
  await expect
    .poll(
      () => page.evaluate(() => Boolean(window.__stores?.useViewerStore.getState().stateLoaded)),
      {
        timeout: 60_000,
      },
    )
    .toBe(true);
});

test("a file on the team's remote but not on this Mac yet opens read-only from there @p1", async ({
  page,
}) => {
  await page.evaluate((path) => {
    (
      window as unknown as { __mockContextRemote: { put(path: string, text: string): void } }
    ).__mockContextRemote.put(path, "<h1>Cursor chat mockup</h1>");
  }, `${CONTENT}/design/mockup.html`);
  expect(await openFile(page, "design/mockup.html")).toMatchObject({
    path: `${CONTENT}/design/mockup.html`,
  });
  const view = page.getByTestId("remote-file-view");
  await expect(view).toBeVisible();
  await expect(view.getByTestId("remote-file-banner")).toHaveText(
    /^From the team's remote, not on this (Mac|computer) yet\.$/,
  );
  const frame = view.getByTestId("remote-file-page");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await expect(
    page.frameLocator("[data-testid='remote-file-page']").getByRole("heading", {
      name: "Cursor chat mockup",
    }),
  ).toBeVisible();
  await view.getByRole("button", { name: "Close" }).first().click();
  await expect(view).toHaveCount(0);
});

test("a file the remote lacks too still says not found @p1", async ({ page }) => {
  expect(await openFile(page, "design/nowhere.html")).toEqual({
    error: `not-found: ${CONTENT}/design/nowhere.html`,
  });
  await expect(page.getByTestId("remote-file-view")).toHaveCount(0);
});
