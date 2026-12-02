// SPDX-License-Identifier: MIT
import type { Locator } from "@playwright/test";
import { inboxFixtureRow } from "../../src/app/mock/inbox-fixtures";
import { compositeOver, contrastRatio, toHexColor } from "../../src/shared/lib/color-contrast";
import { expect, test } from "./harness";
import { builder, INBOX_PANE } from "./inbox-message-view-fixtures";

// The Inbox pane composer's emoji button: the kit's All emoji picker above the composer, a pick
// going in at the caret, and Esc staying in the composer.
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

/** The WCAG contrast of `l`'s colour over the first opaque background behind it. */
async function contrast(l: Locator) {
  const { fg, bg } = await l.evaluate((el) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    let bg: number[] | null = null;
    for (let n: Element | null = el; n && !bg; n = n.parentElement) {
      const c = rgba(getComputedStyle(n).backgroundColor);
      if (c[3] === 255) bg = c;
    }
    return { fg: rgba(getComputedStyle(el).color), bg: bg ?? [255, 255, 255, 255] };
  });
  const hex = (c: number[]) => toHexColor(c.slice(0, 3) as [number, number, number]);
  const fgHex = hex(fg) + fg[3]!.toString(16).padStart(2, "0");
  return contrastRatio(compositeOver(fgHex, hex(bg)), hex(bg));
}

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

for (const scheme of ["light", "dark"] as const)
  test(`the emoji button and the picker's text reach 4.5:1, and its tab icons 3:1 (${scheme})`, async ({
    mountPane,
  }) => {
    const pane = await mountPane(INBOX_PANE, fixtures());
    await pane.setTheme({ id: "codesense", scheme });
    const frame = pane.frame;
    await frame.locator(".ib-row").first().click();
    const button = frame.getByRole("button", { name: "Add emoji" });
    expect(await contrast(button)).toBeGreaterThanOrEqual(4.5);
    await button.click();
    const picker = frame.getByRole("dialog", { name: "All emoji" });
    await expect(picker.locator(".ep-h").first()).toBeVisible();
    await picker.getByRole("searchbox").fill("ro");
    for (const sel of [".ep-search input", ".ep-h", ".ep-foot"])
      expect(await contrast(picker.locator(sel).first()), sel).toBeGreaterThanOrEqual(4.5);
    await picker.getByRole("searchbox").fill("");
    const tabs = picker.locator(".ep-tabs button:visible");
    for (let i = 0; i < (await tabs.count()); i++)
      expect(await contrast(tabs.nth(i)), `tab ${i}`).toBeGreaterThanOrEqual(3);
  });
