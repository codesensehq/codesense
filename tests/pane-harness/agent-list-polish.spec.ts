// SPDX-License-Identifier: MIT
import { AGENT_LIST_PANE, addContext, agentListFixtures } from "./agent-list-fixtures";
import { expect, test } from "./harness";

/**
 * Small finishes on the agent list: the workspace title reads like the other row names, the
 * launched-by glyph says what it means, and a lone context has no header of its own.
 */
test("a workspace title uses the interface font at semibold, like the row names", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, agentListFixtures(3));
  const name = pane.frame.locator(".al-ws-name").first();
  await expect(name).toBeVisible();
  const style = await name.evaluate((el) => {
    const cs = getComputedStyle(el),
      row = getComputedStyle(document.querySelector(".al-name")!);
    return {
      family: cs.fontFamily,
      rowFamily: row.fontFamily,
      weight: Number(cs.fontWeight),
      size: parseFloat(cs.fontSize),
    };
  });
  expect(style.family).toBe(style.rowFamily);
  expect(style.family).not.toMatch(/mono/i);
  expect(style.weight).toBe(600);
  expect(style.size).toBeGreaterThanOrEqual(12);
  expect(style.size).toBeLessThanOrEqual(13);
});

test("the launched-by glyph says who launched the agent and that it is not above it in the tree", async ({
  mountPane,
}) => {
  const fixtures = agentListFixtures(50);
  fixtures.sessions![10].launchedBy = "agent-0";
  fixtures.topics!.agentList.find((r) => r.id === "r10")!.parentId = "r0";
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const via = pane.frame.locator('[data-agent-id="s10"] .al-via');
  await expect(via).toBeVisible();
  await expect(via).toHaveAttribute("title", /Launched by Agent 0, who is not above it/);
  await expect(via).toHaveAttribute("aria-label", /Launched by Agent 0, who is not above it/);
});

test("one context shows no header, and nothing hides behind a saved fold of it", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, agentListFixtures(3));
  const { frame } = pane;
  await expect(frame.locator('[data-agent-id="s0"]')).toBeVisible();
  await expect(frame.locator(".al-team-head")).toHaveCount(0);
  await expect(frame.locator(".al-team")).toHaveCount(0);
  const gap = await frame.evaluate(() => {
    const list = document.querySelector("#list")!.getBoundingClientRect(),
      first = document.querySelector("[data-row-id]:not([hidden])")!.getBoundingClientRect();
    return first.top - list.top;
  });
  // The first card starts at the top of the list, not below an empty header's height.
  expect(gap).toBeLessThan(12);
  await pane.writeUi({ folds: { "#team-fold:fixture:dev": true }, pins: {}, selected: null });
  await expect(frame.locator('[data-agent-id="s0"]')).toBeVisible();
});

test("two contexts each keep their header, with the count", async ({ mountPane }) => {
  const fixtures = agentListFixtures(3);
  addContext(fixtures, 2, "fixture", "ops");
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const heads = pane.frame.locator(".al-team-head");
  await expect(heads).toHaveCount(2);
  await expect(heads.first()).toContainText("Fixture org›dev");
  await expect(heads.first().locator(".al-team-count")).toHaveText("2");
  await expect(heads.nth(1).locator(".al-team-count")).toHaveText("1");
});
