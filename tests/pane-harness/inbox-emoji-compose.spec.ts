// SPDX-License-Identifier: MIT
import { inboxFixtureRow } from "../../src/app/mock/inbox-fixtures";
import { expect, test } from "./harness";
import { builder, INBOX_PANE } from "./inbox-message-view-fixtures";

// The Inbox pane composer's emoji button: the kit's All emoji picker above the composer, a pick
// going in at the caret, and Esc staying in the composer; and its `:` shortcode list.
const team = { org: "fixture", team: "dev" };
const fixtures = () => ({
  width: 420,
  height: 800,
  sessions: [builder],
  inbox: [
    inboxFixtureRow(
      1,
      "Ready for review",
      { from: "builder", fromName: "Builder", contentType: "markdown", unread: false },
      team,
    ),
  ],
});
let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
});
test.afterEach(() => expect(errors).toEqual([]));

test("Add emoji follows Add a GIF, opens All emoji above the composer, and a pick goes in at the caret", async ({
  mountPane,
}) => {
  const pane = await mountPane(INBOX_PANE, fixtures());
  const frame = pane.frame;
  await frame.locator(".ib-row").first().click();
  const button = frame.getByRole("button", { name: "Add emoji" });
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute("aria-haspopup", "dialog");
  expect(await button.evaluate((b) => b.previousElementSibling?.getAttribute("aria-label"))).toBe(
    "Add a GIF",
  );
  const draft = frame.locator("#draft");
  await draft.fill("ship it");
  await draft.evaluate((d: HTMLTextAreaElement) => d.setSelectionRange(4, 4));
  await button.click();
  const picker = frame.getByRole("dialog", { name: "All emoji" });
  await expect(picker).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const search = picker.getByRole("searchbox");
  await expect(search).toBeFocused();
  await expect(picker.locator(".ep-foot")).toContainText("inserts");
  // Above the composer, and inside the pane.
  const pop = await picker.boundingBox();
  const comp = await frame.locator("#composer").boundingBox();
  expect(pop!.y + pop!.height).toBeLessThanOrEqual(comp!.y);
  expect(pop!.y).toBeGreaterThanOrEqual(0);
  await search.fill("rocket");
  await expect(picker.locator('[role="rowgroup"][aria-label="Results"]')).toBeVisible();
  await search.press("Enter");
  await expect(picker).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(draft).toHaveValue("ship🚀 it");
  await expect(draft).toBeFocused();
  expect(await draft.evaluate((d: HTMLTextAreaElement) => d.selectionStart)).toBe(4 + "🚀".length);
  await expect(frame.locator("#send")).toBeEnabled();
  // Nothing was sent: a pick only edits the draft.
  expect((await pane.verbs()).filter(({ verb }) => /AsHuman$/.test(verb))).toHaveLength(0);
});

test("Esc in the picker, or on its button while open, closes it back to the draft and goes no further", async ({
  mountPane,
}) => {
  const pane = await mountPane(INBOX_PANE, fixtures());
  const frame = pane.frame;
  await frame.locator(".ib-row").first().click();
  const draft = frame.locator("#draft");
  await draft.fill("half a thought");
  await frame.evaluate(() => {
    const w = window as unknown as { heard: number };
    w.heard = 0;
    window.addEventListener("keydown", (e) => e.key === "Escape" && w.heard++);
  });
  const button = frame.getByRole("button", { name: "Add emoji" });
  const picker = frame.getByRole("dialog", { name: "All emoji" });
  await button.click();
  await expect(picker.getByRole("searchbox")).toBeFocused();
  await pane.page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(draft).toBeFocused();
  await button.click();
  await expect(picker).toBeVisible();
  await button.focus();
  await pane.page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("half a thought");
  expect(await frame.evaluate(() => (window as unknown as { heard: number }).heard)).toBe(0);
  // The thread is still open.
  await expect(frame.locator("#composer")).toBeVisible();
});

test(": and two letters list matches above the composer; ↓ and Enter put one in, and nothing is sent", async ({
  mountPane,
}) => {
  const pane = await mountPane(INBOX_PANE, fixtures());
  const frame = pane.frame;
  await frame.locator(".ib-row").first().click();
  const draft = frame.locator("#draft");
  await expect(draft).toHaveAttribute("aria-autocomplete", "list");
  await draft.click();
  await draft.pressSequentially("Merged and green :part");
  const list = frame.getByRole("listbox", { name: "Emoji matching :part" });
  await expect(list).toBeVisible();
  const options = list.getByRole("option");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await expect(draft).toHaveAttribute(
    "aria-activedescendant",
    (await options.first().getAttribute("id"))!,
  );
  // Above the composer, at its left, inside the pane.
  const box = await list.boundingBox();
  const comp = await frame.locator("#composer").boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(comp!.y);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x).toBeLessThan(comp!.x + 24);
  await pane.page.keyboard.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await pane.page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(draft).toHaveValue("Merged and green 🥳 ");
  await expect(draft).toBeFocused();
  await expect(frame.locator("#send")).toBeEnabled();
  expect((await pane.verbs()).filter(({ verb }) => /AsHuman$/.test(verb))).toHaveLength(0);
});

test("Esc closes the : list and goes no further; a time or a link never opens it", async ({
  mountPane,
}) => {
  const pane = await mountPane(INBOX_PANE, fixtures());
  const frame = pane.frame;
  await frame.locator(".ib-row").first().click();
  const draft = frame.locator("#draft");
  await frame.evaluate(() => {
    const w = window as unknown as { heard: number };
    w.heard = 0;
    window.addEventListener("keydown", (e) => e.key === "Escape" && w.heard++);
  });
  await draft.click();
  await draft.pressSequentially("at 12:30 see http://x");
  await expect(frame.getByRole("listbox")).toHaveCount(0);
  await draft.fill("");
  await draft.pressSequentially("half :rocket");
  const list = frame.getByRole("listbox", { name: "Emoji matching :rocket" });
  await expect(list).toBeVisible();
  await pane.page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("half :rocket");
  expect(await frame.evaluate(() => (window as unknown as { heard: number }).heard)).toBe(0);
  await expect(frame.locator("#composer")).toBeVisible();
});
