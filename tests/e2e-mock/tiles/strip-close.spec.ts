// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, mainSlotOn, slotShowsInItsProject } from "./fixtures/app-layout";

slotShowsInItsProject(test);

/**
 * Closing an open-work strip chip, with tiles on (`?tiles=on`), closes its tiles only: the story's
 * agents keep running. No terminal close or kill reaches the backend, the story's sessions keep
 * their ids, and the chip's slot empties while the later chips keep their numbers.
 */

// The agents world's team, and its story workspace with five sessions.
const TEAM_KEY = "acme/widgets:default";
const STORY = "BUG-142";
const STORE = "/src/shared/stores/viewer-store.ts";
// Every IPC that ends or closes a terminal.
const ENDING = [
  "terminal_close_tab",
  "terminal_close_workspace",
  "terminal_kill_tab",
  "kill_session",
  "end_unowned_terminal_session",
];

/** The story workspace's sessions, shown and hidden, whether it is open or closed. */
const storySessions = (page: Page) =>
  page.evaluate(
    async ([store, teamKey, id]) => {
      const { selectWorkspaceTabs, selectHiddenTerminalTabs } = await import(
        /* @vite-ignore */ store
      );
      const s = window.__stores!.useViewerStore.getState();
      return [
        ...selectWorkspaceTabs(s, teamKey, id),
        ...selectHiddenTerminalTabs(s, teamKey, id),
      ].map((tab: { sessionId: string }) => tab.sessionId);
    },
    [STORE, TEAM_KEY, STORY] as const,
  );

async function openStrip(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(page.getByRole("navigation", { name: "Open work" })).toBeVisible();
}

test("closing a story's chip ends no agent and keeps its sessions @p0", async ({ page }) => {
  await openStrip(page);
  const strip = page.getByRole("navigation", { name: "Open work" });
  const chip = strip.locator(`[data-strip-chip="${STORY}"]`);
  await expect(chip).toHaveCount(1);
  // Main-workspace mode: the pill's name ends in its slot's chord ("BUG-142, Ctrl+3, ...").
  // Classic mode: the chip shows the slot's number.
  const main = await mainSlotOn(page);
  const slot = main
    ? (await chip.getAttribute("aria-label"))?.match(/\+(\d+)/)?.[1]
    : (await chip.locator("[data-strip-key]").textContent())?.replace(/\D/g, "");
  expect(slot).toBeTruthy();
  const later = strip.locator("[data-strip-chip]").last();
  const laterName = await later.getAttribute("aria-label");
  const before = await storySessions(page);
  expect(before.length).toBeGreaterThan(0);

  await page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => unknown };
      __stripIpc: string[];
    };
    w.__stripIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      w.__stripIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });

  if (main) {
    // The pill's ✕ shows on hover and is the pill's own, outside the accessibility tree.
    const pill = strip.locator(`[data-strip-item="chip"][data-strip-label="${STORY}"]`);
    await pill.hover();
    await pill.locator("[data-strip-close]").click();
  } else {
    await chip.hover();
    await strip.getByRole("button", { name: `Close ${STORY}` }).click();
  }
  await expect(chip).toHaveCount(0);

  const ipc = await page.evaluate(() => (window as unknown as { __stripIpc: string[] }).__stripIpc);
  expect(ipc.filter((cmd) => ENDING.includes(cmd))).toEqual([]);
  expect(await storySessions(page)).toEqual(before);
  // Its slot shows empty and the chip after it keeps its number.
  await expect(strip.getByText(`Slot ${slot}, empty`)).toHaveCount(1);
  await expect(strip.locator("[data-strip-chip]").last()).toHaveAttribute(
    "aria-label",
    laterName ?? "",
  );
});
