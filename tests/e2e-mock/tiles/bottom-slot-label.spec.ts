// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";
import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * The bottom slot's label and its picker (`tilesBottomSlot` on): the label leads the strip's row
 * naming the shown workspace; ▾ opens a listbox of the strip's workspaces above it; picking one
 * shows it in the slot and leaves the one before open with its terminals running; F6 enters the
 * slot at the label; Esc closes back to it; ⌘K's command opens the same picker; it passes axe.
 */

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => localStorage.setItem("mock.tilesBottomSlot", "on"));
});

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";

async function openSlot(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(label(page)).toBeVisible();
}

const label = (page: Page) => page.getByRole("button", { name: /^Bottom slot: / });

const shown = (page: Page) =>
  page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey] ?? null,
    TEAM_KEY,
  );

const STORE = "/src/shared/stores/viewer-store.ts";

/** Every open workspace's terminal sessions, shown and hidden, by workspace. */
const sessions = (page: Page) =>
  page.evaluate(
    async ([store, teamKey]) => {
      const { selectWorkspaceTabs, selectHiddenTerminalTabs } = await import(
        /* @vite-ignore */ store
      );
      const s = window.__stores!.useViewerStore.getState();
      return Object.fromEntries(
        (s.workspaces[teamKey] ?? []).map((ws: { id: string }) => [
          ws.id,
          [
            ...selectWorkspaceTabs(s, teamKey, ws.id),
            ...selectHiddenTerminalTabs(s, teamKey, ws.id),
          ].map((tab: { sessionId: string }) => tab.sessionId),
        ]),
      );
    },
    [STORE, TEAM_KEY] as const,
  );

/** The backend calls that end a session or its process. */
const ENDING = [
  "terminal_close_tab",
  "terminal_close_workspace",
  "terminal_kill_tab",
  "kill_session",
  "end_unowned_terminal_session",
];

/** Records every backend call from now on into `window.__slotIpc`. */
const watchIpc = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => unknown };
      __slotIpc: string[];
    };
    w.__slotIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      w.__slotIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });
const ipc = (page: Page) =>
  page.evaluate(() => (window as unknown as { __slotIpc: string[] }).__slotIpc);

const listed = (violations: Array<{ id: string; nodes: Array<{ target: unknown }> }>) =>
  violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(" | ")}`);

test("▾ lists the strip's workspaces; a pick shows one in the slot, the one before still open @p0", async ({
  page,
}) => {
  await openSlot(page);
  const strip = page.getByRole("navigation", { name: "Open work" });
  const chips = strip.locator("[data-strip-chip]");
  const ids = await chips.evaluateAll((els) => els.map((el) => el.getAttribute("data-strip-chip")));
  const before = await shown(page);
  const terminals = await sessions(page);
  // The one shown before has sessions to keep running.
  expect(terminals[before!]?.length ?? 0).toBeGreaterThan(0);
  // The label leads the row and names the shown workspace.
  expect(await strip.evaluate((el) => el.firstElementChild?.hasAttribute("data-slot-label"))).toBe(
    true,
  );
  await expect(label(page)).toHaveAttribute("aria-haspopup", "listbox");

  await label(page).click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole("option")).toHaveCount(ids.length);
  // It opens above the label.
  const pickerBox = (await listbox.boundingBox())!;
  const labelBox = (await label(page).boundingBox())!;
  expect(pickerBox.y + pickerBox.height).toBeLessThanOrEqual(labelBox.y);

  const axe = await new AxeBuilder({ page })
    .include("[data-slot-label-picker]")
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(listed(axe.violations)).toEqual([]);

  const target = ids.find((id) => id !== before)!;
  const row = listbox.locator(`[data-slot-picker-row="${target}"]`);
  await watchIpc(page);
  await row.click();
  await expect(listbox).toHaveCount(0);
  await expect.poll(() => shown(page)).toBe(target);
  await expect(page.locator(`[data-tile-body="${target}"][data-tile-shown="true"]`)).toBeVisible();
  // The one before stays open in the strip, its terminals running.
  await expect(strip.locator(`[data-strip-chip="${before}"]`)).toHaveCount(1);
  expect(await sessions(page)).toEqual(terminals);
  expect((await ipc(page)).filter((cmd) => ENDING.includes(cmd))).toEqual([]);
});

test("from the keyboard: F6 lands on the label, ↓ opens, typing filters, Enter picks, Esc closes @p0", async ({
  page,
}) => {
  await openSlot(page);
  const strip = page.getByRole("navigation", { name: "Open work" });
  const chips = strip.locator("[data-strip-chip]");
  // F6 into the slot lands on the label, on a cold start…
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  for (
    let i = 0;
    i < 8 && !(await label(page).evaluate((el) => el === document.activeElement));
    i++
  )
    await page.keyboard.press("F6");
  await expect(label(page)).toBeFocused();
  // …and again after a chip's click, which moves focus on into its terminal: F6 leaves it.
  await chips.first().click();
  await expect(page.locator(".xterm-helper-textarea:focus")).toHaveCount(1);
  for (
    let i = 0;
    i < 8 && !(await label(page).evaluate((el) => el === document.activeElement));
    i++
  )
    await page.keyboard.press("F6");
  await expect(label(page)).toBeFocused();
  await expect(label(page)).toHaveAttribute("data-slot-focused", "true");

  // Esc closes back to the label.
  await page.keyboard.press("ArrowDown");
  const find = page.getByRole("combobox", { name: "Find a workspace" });
  await expect(find).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(label(page)).toBeFocused();

  // Typing filters; Enter picks the active row.
  const before = await shown(page);
  await page.keyboard.press("Enter");
  const rows = page.locator("[data-slot-label-picker]").getByRole("option");
  await expect(rows.first()).toBeVisible();
  const target = await rows.evaluateAll(
    (els, before) =>
      els.map((el) => el.getAttribute("data-slot-picker-row")).find((id) => id && id !== before),
    before,
  );
  const name = (await page
    .locator(`[data-slot-picker-row="${target}"] [data-slot-picker-name]`)
    .textContent())!;
  await find.fill(name);
  // Filtering makes the first match active: it is the one picked.
  await expect(find).toHaveAttribute(
    "aria-activedescendant",
    (await page.locator(`[data-slot-picker-row="${target}"]`).getAttribute("id"))!,
  );
  await page.keyboard.press("Enter");
  await expect.poll(() => shown(page)).toBe(target);
});

test("⌘K's Bottom slot: change workspace… opens the same picker @p0", async ({ page }) => {
  await openSlot(page);
  await page.evaluate(() => window.__stores!.useUiStore.getState().setCommandPaletteOpen(true));
  await page.keyboard.type("Bottom slot: change");
  await page.getByRole("option", { name: /Bottom slot: change workspace/ }).click();
  await expect(page.getByRole("combobox", { name: "Find a workspace" })).toBeFocused();
  await expect(page.locator("[data-slot-label-picker]")).toBeVisible();
});
