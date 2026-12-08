// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * "Restoring session…" says a terminal is being brought back after an app restart. It never
 * shows on an agent's chat or CLI that already painted in this run: a hidden display released
 * under memory pressure rebuilds quietly, and the label never draws over the chat that covers it.
 */

const BUG = "BUG-142";
const AGENT_TAB = "sess-login-lead";
const MANAGER = "/src/shared/terminal/terminal-manager.ts";
/** Past the 300 ms the label waits before it shows. */
const SLOW_MS = 600;

const split = (page: Page) => page.getByTestId(`inbox-split-${AGENT_TAB}`);
const chatSeg = (page: Page) => page.getByTestId(`chat-cli-switch-${AGENT_TAB}-chat`);
const cliSeg = (page: Page) => page.getByTestId(`chat-cli-switch-${AGENT_TAB}-cli`);
const restoring = (page: Page) => split(page).getByText("Restoring session…");
const startupOverlay = (page: Page) => split(page).getByTestId("pane-startup-overlay");

async function boot(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team");
  await page.getByRole("button", { name: "Full screen" }).click();
  await page.getByTestId(`tile-zoom-${BUG}`).click();
  await expect(chatSeg(page)).toBeVisible();
  // The covered CLI has painted: its display exists and drew a frame.
  await expect(split(page).locator(".xterm")).toHaveCount(1);
}

/** Release the covered CLI's display, as memory pressure or a parked-output overflow does. */
const evict = (page: Page) =>
  page.evaluate(
    async ([module, session]) => {
      const { terminalManager } = await import(/* @vite-ignore */ module);
      return terminalManager.evict(session) as boolean;
    },
    [MANAGER, AGENT_TAB] as const,
  );

test.describe("no restoring overlay on a live session @p0", () => {
  test.beforeEach(async ({ page }) => boot(page));

  test("an evicted CLI under the chat draws nothing over it", async ({ page }) => {
    expect(await evict(page)).toBe(true);
    await page.waitForTimeout(SLOW_MS);
    await expect(startupOverlay(page)).toHaveCount(0);
    await expect(restoring(page)).toHaveCount(0);
  });

  test("a session that painted is latched as live, so a remount never restores it", async ({
    page,
  }) => {
    const painted = await page.evaluate(async (session) => {
      const { hasPainted } = await import(/* @vite-ignore */ "/src/shared/lib/terminal-open.ts");
      return hasPainted(session) as boolean;
    }, AGENT_TAB);
    expect(painted).toBe(true);
  });

  test("flipping to an evicted CLI rebuilds it without the label", async ({ page }) => {
    expect(await evict(page)).toBe(true);
    await page.waitForTimeout(SLOW_MS);
    await cliSeg(page).click();
    await expect(cliSeg(page)).toHaveAttribute("aria-checked", "true");
    // Watch the whole rebuild: the label never shows at any frame.
    const seen = await page.evaluate(
      (tab) =>
        new Promise<boolean>((resolve) => {
          const root = document.querySelector(`[data-testid="inbox-split-${tab}"]`)!;
          const end = performance.now() + 1_500;
          const poll = () => {
            if (root.textContent?.includes("Restoring session…")) return resolve(true);
            if (performance.now() > end) return resolve(false);
            requestAnimationFrame(poll);
          };
          poll();
        }),
      AGENT_TAB,
    );
    expect(seen).toBe(false);
  });
});
