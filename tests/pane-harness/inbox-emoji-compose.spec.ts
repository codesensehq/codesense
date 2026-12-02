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

test("↑ wraps to the last row and Tab puts it in, which Recent then offers; Esc then Enter sends the draft as typed", async ({
  mountPane,
}) => {
  const pane = await mountPane(INBOX_PANE, fixtures());
  const frame = pane.frame;
  await frame.locator(".ib-row").first().click();
  const draft = frame.locator("#draft");
  await draft.click();
  await draft.pressSequentially("so :thumbs");
  const list = frame.getByRole("listbox", { name: "Emoji matching :thumbs" });
  const options = list.getByRole("option");
  await expect(options).toHaveCount(2);
  await pane.page.keyboard.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await expect(draft).toHaveAttribute(
    "aria-activedescendant",
    (await options.last().getAttribute("id"))!,
  );
  await pane.page.keyboard.press("Tab");
  await expect(list).toBeHidden();
  await expect(draft).toHaveValue("so 👎 ");
  await expect(draft).toBeFocused();
  expect((await pane.verbs()).filter(({ verb }) => /AsHuman$/.test(verb))).toHaveLength(0);
  // A shortcode pick counts toward Recent, as a picker pick does.
  await frame.getByRole("button", { name: "Add emoji" }).click();
  const picker = frame.getByRole("dialog", { name: "All emoji" });
  await expect(
    picker.locator('[role="rowgroup"][aria-label="Recent"] [role="gridcell"]').first(),
  ).toHaveText("👎");
  await pane.page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await draft.pressSequentially(":rocket");
  await expect(frame.getByRole("listbox", { name: "Emoji matching :rocket" })).toBeVisible();
  await pane.page.keyboard.press("Escape");
  await pane.page.keyboard.press("Enter");
  await expect
    .poll(async () =>
      (await pane.verbs())
        .filter(({ verb }) => /AsHuman$/.test(verb))
        .map(({ args }) => JSON.stringify(args)),
    )
    .toEqual([expect.stringContaining("so 👎 :rocket")]);
});

test("a click on a row puts it in and keeps focus in the draft", async ({ mountPane }) => {
  const pane = await mountPane(INBOX_PANE, fixtures());
  const frame = pane.frame;
  await frame.locator(".ib-row").first().click();
  const draft = frame.locator("#draft");
  await draft.click();
  await draft.pressSequentially(":party");
  const list = frame.getByRole("listbox", { name: "Emoji matching :party" });
  await list.getByRole("option", { name: "partying face" }).click();
  await expect(list).toBeHidden();
  await expect(draft).toHaveValue("🥳 ");
  await expect(draft).toBeFocused();
});

test("opening another conversation closes the list", async ({ mountPane }) => {
  const base = fixtures();
  const pane = await mountPane(INBOX_PANE, {
    ...base,
    inbox: [
      ...base.inbox,
      inboxFixtureRow(
        2,
        "Second thread",
        { from: "reviewer", fromName: "Reviewer", contentType: "markdown", unread: false },
        team,
      ),
    ],
  });
  const frame = pane.frame;
  await frame.locator(".ib-row").first().click();
  const draft = frame.locator("#draft");
  await draft.click();
  await draft.pressSequentially("half :party");
  const list = frame.getByRole("listbox", { name: "Emoji matching :party" });
  await expect(list).toBeVisible();
  const other = (await frame.locator(".ib-row").count()) > 1;
  expect(other).toBe(true);
  // The host opens the other one, with focus still in the draft.
  await pane.sendIntent({ messageId: 2, ...team });
  await expect(draft).not.toHaveValue("half :party");
  await expect(list).toBeHidden();
  await expect(draft).not.toHaveAttribute("aria-activedescendant");
});

for (const scheme of ["light", "dark"] as const)
  test(`the list's text holds 4.5:1 on its ground in ${scheme}`, async ({ mountPane }) => {
    const pane = await mountPane(INBOX_PANE, { ...fixtures(), theme: { id: "codesense", scheme } });
    const frame = pane.frame;
    await frame.locator(".ib-row").first().click();
    const draft = frame.locator("#draft");
    await draft.click();
    await draft.pressSequentially(":celebrat");
    const list = frame.getByRole("listbox", { name: "Emoji matching :celebrat" });
    await expect(list.getByRole("option")).toHaveCount(6);
    const selected = list.locator('[aria-selected="true"]');
    const foot = list.locator(".sc-foot");
    for (const [name, text] of [
      ["selected name", selected.locator(".sc-nm")],
      ["selected keyword", selected.locator(".sc-kw")],
      ["name", list.locator('[aria-selected="false"] .sc-nm').first()],
      ["keyword", list.locator('[aria-selected="false"] .sc-kw').first()],
      ["key line", foot],
      ["key", foot.locator("kbd").first()],
    ] as const)
      expect(await contrastOf(text), name).toBeGreaterThanOrEqual(4.5);
  });

/** Text colour against the first opaque background at or above it. */
function contrastOf(l: import("@playwright/test").Locator) {
  return l.evaluate((el) => {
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
    const lum = ([r, g, b]: number[]) => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r!) + 0.7152 * ch(g!) + 0.0722 * ch(b!);
    };
    const [a, b] = [lum(rgba(getComputedStyle(el).color)), lum(bg ?? [255, 255, 255])];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}
