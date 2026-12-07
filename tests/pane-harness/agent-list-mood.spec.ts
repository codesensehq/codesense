// SPDX-License-Identifier: MIT
import { AGENT_LIST_PANE, agentListFixtures } from "./agent-list-fixtures";
import { expect, test } from "./harness";

/**
 * The badge on a face is the agent's mood, set through signal_progress; a steady agent has none.
 * The chess-piece role badge is gone from the rows, and the role reads in the row's tooltip.
 */
test("no row wears a chess-piece role badge, and the role is in the tooltip", async ({
  mountPane,
}) => {
  const pane = await mountPane(AGENT_LIST_PANE, agentListFixtures(4));
  const { frame } = pane;
  await expect(frame.locator('[data-agent-id="s0"]')).toBeVisible();
  await expect(frame.locator(".al-piece, .ag-piece")).toHaveCount(0);
  await expect(frame.locator('[data-agent-id="s0"] .al-main')).toHaveAttribute(
    "title",
    /Developer/,
  );
});

test("a steady agent shows no mood badge", async ({ mountPane }) => {
  const pane = await mountPane(AGENT_LIST_PANE, agentListFixtures(4));
  await expect(pane.frame.locator('[data-agent-id="s0"]')).toBeVisible();
  await expect(pane.frame.locator(".al-mood")).toHaveCount(0);
});

test("a mood badge is a 14px disc with a 12px glyph at the bottom right of the face", async ({
  mountPane,
}) => {
  const fixtures = agentListFixtures(4);
  (fixtures.sessions![0] as { mood?: string }).mood = "sunny";
  (fixtures.sessions![3] as { mood?: string }).mood = "blocked";
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const { frame } = pane;
  const badge = frame.locator('[data-agent-id="s0"] .al-mood');
  await expect(badge).toHaveAttribute("data-mood", "sunny");
  await expect(badge).toHaveAttribute("data-corner", "bottom-right");
  await expect(frame.locator('[data-agent-id="s3"] .al-mood')).toHaveAttribute(
    "data-mood",
    "blocked",
  );
  const geometry = await frame.locator('[data-agent-id="s0"]').evaluate((row) => {
    const face = row.querySelector(".al-face")!.getBoundingClientRect(),
      disc = row.querySelector(".al-mood")!.getBoundingClientRect(),
      glyph = row.querySelector(".al-mood svg")!.getBoundingClientRect();
    return {
      disc: [disc.width, disc.height],
      glyph: [glyph.width, glyph.height],
      right: disc.left + disc.width / 2 > face.left + face.width / 2,
      bottom: disc.top + disc.height / 2 > face.top + face.height / 2,
    };
  });
  expect(geometry).toEqual({ disc: [14, 14], glyph: [12, 12], right: true, bottom: true });
});

test("every mood has its own glyph", async ({ mountPane }) => {
  const fixtures = agentListFixtures(5);
  const moods = ["sunny", "cloudy", "struggling", "blocked"];
  [0, 1, 3, 4].forEach((row, i) => {
    (fixtures.sessions![row] as { mood?: string }).mood = moods[i];
  });
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const html = await pane.frame
    .locator(".al-mood")
    .evaluateAll((els) => els.map((el) => el.querySelector("svg")!.innerHTML));
  expect(html).toHaveLength(4);
  expect(new Set(html).size).toBe(4);
});

test("the badge moves to the top right while the amber ? is on the face", async ({ mountPane }) => {
  const fixtures = agentListFixtures(4);
  (fixtures.sessions![2] as { mood?: string }).mood = "struggling";
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  const row = pane.frame.locator('[data-agent-id="s2"]');
  await expect(row.locator(".al-mood")).toHaveAttribute("data-corner", "top-right");
  const top = await row.evaluate((el) => {
    const face = el.querySelector(".al-face")!.getBoundingClientRect(),
      disc = el.querySelector(".al-mood")!.getBoundingClientRect();
    return disc.top + disc.height / 2 < face.top + face.height / 2;
  });
  expect(top).toBe(true);
});

test("a mood the list does not know reads as steady", async ({ mountPane }) => {
  const fixtures = agentListFixtures(2);
  (fixtures.sessions![0] as { mood?: string }).mood = "elated";
  const pane = await mountPane(AGENT_LIST_PANE, fixtures);
  await expect(pane.frame.locator('[data-agent-id="s0"]')).toBeVisible();
  await expect(pane.frame.locator(".al-mood")).toHaveCount(0);
});
