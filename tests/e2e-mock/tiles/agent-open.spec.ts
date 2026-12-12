// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import {
  activeTeamKey,
  agentOpen,
  holdLayout,
  skipForemanLanding,
  slotShowsInItsProject,
  writeLayout,
} from "./fixtures/app-layout";
import { watchProbeLoads, writeProbe } from "./fixtures/probe";
import { leaf } from "./fixtures/tile-host";

slotShowsInItsProject(test);
test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * An agent's tile_open adds a tile without touching the person's focus. The new tab reads "added
 * by <agent>" and pulses once, a background open also wears a dot, and one status line says what
 * opened with Show and Undo.
 */

const ORG = "codesense/docs";
const TEAM = "getting-started";
const TEAM_KEY = `${ORG}:${TEAM}`;
const dashboardKey = (id: string) => `dashboard:team:${ORG}:${TEAM}/${id}`;

test("an agent's open marks its tab, pulses once and posts Show and Undo without moving focus @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const run = randomUUID().slice(0, 8);
  const [agentTile, beside, away] = ["agent", "beside", "away"].map((n) => `board-${run}-${n}`);
  await watchProbeLoads(page);
  for (const id of [agentTile, beside, away]) await writeProbe(page, TEAM, id);
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 30_000 }).toBe(TEAM_KEY);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, leaf(dashboardKey(agentTile)));
  await expect(page.locator(`iframe[src*="/${agentTile}.html"]`)).toHaveCount(1);

  // The person is typing somewhere: an agent's open must leave it be.
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "focus-keeper";
    input.setAttribute("aria-label", "focus keeper");
    document.body.append(input);
    input.focus();
    const seen = ((window as unknown as { pulses: string[] }).pulses = []);
    document.addEventListener(
      "animationstart",
      (event) => {
        const target = event.target as Element;
        if (target.hasAttribute("data-tile-tab-added"))
          seen.push(`${target.closest("[data-tile-tab]")?.getAttribute("data-tile-tab")}`);
      },
      true,
    );
  });
  const focused = () =>
    page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  expect(await focused()).toBe("focus-keeper");

  // Beside the calling agent's tile: marked and pulsing, no dot.
  expect(
    await agentOpen(page, TEAM_KEY, {
      ref: dashboardKey(beside),
      caller: dashboardKey(agentTile),
      agent: "dev",
    }),
  ).toBe("besideAgent");
  const besideTab = page.locator(`[data-tile-tab="${dashboardKey(beside)}"] [role="tab"]`);
  await expect(besideTab).toHaveAttribute("aria-label", new RegExp(`${beside}.*added by dev`));
  await expect(besideTab.locator("[data-tile-tab-added-dot]")).toHaveCount(0);

  // With no tile of the agent's shown: the background, with the accent dot.
  expect(
    await agentOpen(page, TEAM_KEY, { ref: dashboardKey(away), caller: null, agent: "dev" }),
  ).toBe("backgroundTab");
  const awayTab = page.locator(`[data-tile-tab="${dashboardKey(away)}"] [role="tab"]`);
  await expect(awayTab).toHaveAttribute("aria-label", new RegExp(`${away}.*added by dev`));
  await expect(awayTab.locator("[data-tile-tab-added-dot]")).toHaveCount(1);

  // The pulse runs once and ends: one animationstart per tab, none still running.
  await page.waitForTimeout(1_500);
  const pulses = await page.evaluate(() => (window as unknown as { pulses: string[] }).pulses);
  expect(pulses.filter((key) => key === dashboardKey(away))).toHaveLength(1);
  expect(pulses.filter((key) => key === dashboardKey(beside))).toHaveLength(1);
  expect(
    await awayTab.evaluate((el) => ({
      name: getComputedStyle(el).animationName,
      count: getComputedStyle(el).animationIterationCount,
      running: el.getAnimations().length,
    })),
  ).toEqual({ name: "cs-tile-tab-added", count: "1", running: 0 });

  // Focus never moved.
  expect(await focused()).toBe("focus-keeper");

  // The status line shows the first open, with Show and Undo beside it; the second waits.
  const line = page.getByTestId("status-line");
  await expect(line).toContainText(`dev opened ${beside}`);
  await expect(line.getByRole("button", { name: "Show" })).toBeVisible();
  await expect(line.getByRole("button", { name: /^Undo .*Z$/ })).toBeVisible();
});
