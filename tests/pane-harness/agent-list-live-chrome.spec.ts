// SPDX-License-Identifier: MIT
import { test, expect } from "./harness";
import { AGENT_LIST_PANE, agentListFixtures } from "./agent-list-fixtures";

test("tally filters keep keyboard focus through activation and live updates", async ({
  mountPane,
}) => {
  const fixtures = agentListFixtures(5);
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const waiting = pane.frame.locator(".al-waiting");
  await waiting.focus();
  await pane.upsert("sessions", {
    ...fixtures.sessions![4],
    progress: { note: "Working on the pane" },
  });
  await expect(waiting).toBeFocused();
  await waiting.press("Enter");
  await expect(waiting).toHaveAttribute("aria-pressed", "true");
  await expect(waiting).toBeFocused();
});

test("tallies keep active parents working and crashed separate", async ({ mountPane }) => {
  const fixtures = agentListFixtures(3);
  Object.assign(fixtures.sessions![0], { effectiveStatus: "idle", subagents: 2 });
  Object.assign(fixtures.sessions![1], { effectiveStatus: "crashed", subagents: 0 });
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const tally = pane.frame.locator("#al-tally");
  await expect(tally.locator('[data-status="needs"]')).toContainText("1 waiting");
  await expect(tally.locator('[data-status="crashed"]')).toHaveAttribute("aria-label", "1 crashed");
  await expect(tally.locator('button[data-status="working"]')).toHaveText("1");
  await expect(tally.locator('button[data-status="idle"]')).toHaveCount(0);
});

test("a live update between tally pointer press and release preserves its click", async ({
  mountPane,
}) => {
  const fixtures = agentListFixtures(5);
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const waiting = pane.frame.locator(".al-waiting");
  const bounds = (await waiting.boundingBox())!;
  await pane.page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await pane.page.mouse.down();
  await waiting.evaluate((el) => ((window as any).pressedTally = el));
  await pane.upsert("sessions", {
    ...fixtures.sessions![4],
    progress: { note: "A live heartbeat" },
  });
  await expect.poll(() => waiting.evaluate((el) => (window as any).pressedTally === el)).toBe(true);
  await pane.page.mouse.up();
  await expect(waiting).toHaveAttribute("aria-pressed", "true");
});

test("pins keep their compact height when they hold roles", async ({ mountPane }) => {
  const fixtures = agentListFixtures(3);
  fixtures.sessions![0].roleHoldings = [{ name: "builder", label: "Builder" }];
  fixtures.topics!.agentList.find((r) => r.rowType === "state")!.pane = { pinnedRefs: ["r0"] };
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const pin = pane.frame.locator('[data-row-id="pinned:r0"]');
  await expect(pin).toBeVisible();
  expect((await pin.boundingBox())!.height).toBe(28);
  await expect(pin.locator(".al-main")).toHaveAttribute("aria-label", /Holds: builder/);
});
