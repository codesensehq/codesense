// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

// ⌘Z after an emoji insert in the story chat's composer (`?harness=gif-composer&host=tile`, the
// real composer on a fake adapter): the shortcode list's insert and the picker's both go through
// the browser's insertText, so they join the undo stack. Chromium keeps typing and the insert as
// separate undo steps, so one undo gives back the typed text; WebKit merges them, so one undo
// removes both and the glyph is gone.

const W = 540;
const H = 460;

async function open(page: Page) {
  await page.setViewportSize({ width: 1200, height: 800 });
  const q = new URLSearchParams({
    harness: "gif-composer",
    host: "tile",
    w: String(W),
    h: String(H),
    theme: "dark",
    consent: "1",
    fail: "0",
  });
  await page.goto(`/?${q}`);
  await expect(page.getByTestId("workspace-chat-gif")).toBeVisible();
  const field = page.getByLabel("Compose message");
  await field.click();
  return field;
}

test("the undo key works in the composer @p0", async ({ page }) => {
  const field = await open(page);
  await field.pressSequentially("abc");
  await expect(field).toHaveValue("abc");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).not.toHaveValue("abc");
});

test("undo takes back a shortcode insert @p0", async ({ page, browserName }) => {
  const field = await open(page);
  await field.pressSequentially("hi :smi");
  const row = page
    .getByRole("listbox", { name: /Emoji matching :smi/ })
    .getByRole("option")
    .first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(field).not.toHaveValue(/^hi :smi/);
  const inserted = await field.inputValue();
  expect(inserted).toMatch(/^hi \S+ $/);
  await page.keyboard.press("ControlOrMeta+z");
  if (browserName === "webkit") {
    // WebKit merges the typing and the insert into one step.
    await expect(field).not.toHaveValue(inserted);
    expect(await field.inputValue()).not.toContain(inserted.slice(3, -1));
  } else {
    await expect(field).toHaveValue("hi :smi");
  }
});

test("undo takes back a picker insert over a selection @p0", async ({ page, browserName }) => {
  const field = await open(page);
  await field.pressSequentially("hi there");
  for (let i = 0; i < "there".length; i++) await page.keyboard.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "Add emoji" }).click();
  const picker = page.locator(".cs-emoji.ep");
  await picker.getByRole("searchbox").fill("rocket");
  await picker
    .getByRole("gridcell", { name: /rocket/i })
    .first()
    .click();
  await expect(field).toHaveValue("hi 🚀");
  await expect(field).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  if (browserName === "webkit") {
    await expect(field).not.toHaveValue(/🚀/);
  } else {
    await expect(field).toHaveValue("hi there");
  }
});
