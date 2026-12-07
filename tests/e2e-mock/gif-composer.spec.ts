// SPDX-License-Identifier: MIT
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { compositeOver, contrastRatio, toHexColor } from "../../src/shared/lib/color-contrast";

// The story chat's GIF picker in the app (`?harness=gif-composer`): the real composer and kit
// picker on a recording fake adapter, in the chat overlay's box and in a tile beside a
// neighbour. It checks the popover and sheet forms at each size, the foot text, and the 250 px
// form with an error, and writes screenshots to GIF_SHOTS_DIR (test-results by default). The
// 1:1 chat's composer (`host=dm`) gets the same checks, and a lone emoji's screenshot.

const SHOTS = process.env.GIF_SHOTS_DIR ?? "test-results/gif-composer";
mkdirSync(SHOTS, { recursive: true });

type Host = "inbox" | "tile";
type Theme = "light" | "dark";
interface Open {
  host?: Host;
  w?: number;
  h?: number;
  theme?: Theme;
  consent?: boolean;
  fail?: boolean;
}

const INBOX: [number, number] = [440, 640];
const SHEETS: Array<[number, number]> = [
  [250, 250],
  [330, 230],
  [480, 300],
  [540, 400],
];
const POPOVER: [number, number] = [540, 460];
// Tall enough for the popover above a composer with a GIF staged.
const STAGED_POPOVER: [number, number] = [540, 640];

async function open(page: Page, o: Open = {}) {
  const [w, h] = [o.w ?? INBOX[0], o.h ?? INBOX[1]];
  await page.setViewportSize({ width: Math.max(1200, w * 2 + 80), height: Math.max(800, h + 120) });
  const q = new URLSearchParams({
    harness: "gif-composer",
    host: o.host ?? "inbox",
    w: String(w),
    h: String(h),
    theme: o.theme ?? "dark",
    consent: o.consent === false ? "0" : "1",
    fail: o.fail ? "1" : "0",
  });
  await page.goto(`/?${q}`);
  await expect(page.locator("html")).toHaveClass(new RegExp(o.theme ?? "dark"));
  await expect(page.getByTestId("workspace-chat-gif")).toBeVisible();
  // The harness sizes the chat itself; its host grows by its chrome.
  await expect
    .poll(async () => {
      const r = await chat(page).boundingBox();
      return r && [Math.round(r.width), Math.round(r.height)];
    })
    .toEqual([w, h]);
  return page;
}

const picker = (page: Page) => page.locator(".cs-gif.gp");
const chat = (page: Page) => page.locator(".wc").first();
const box = async (l: Locator) => (await l.boundingBox())!;

async function openPicker(page: Page) {
  await page.getByTestId("workspace-chat-gif").click();
  await expect(picker(page)).toBeVisible();
}
async function search(page: Page, query = "ship it") {
  await page.locator(".gp-input").fill(query);
  await expect(page.locator(".gp-grid [role=option]")).toHaveCount(10);
  // The stills are SVG data URIs: let them draw before a screenshot.
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLImageElement>(".gp-grid img")].every((i) => i.complete),
  );
}
async function stage(page: Page) {
  await openPicker(page);
  await search(page);
  await page.locator(".gp-grid [role=option]").first().click();
  await expect(page.locator(".wc-gif-stage .gs")).toBeVisible();
}
const shot = (page: Page, name: string) =>
  page.getByTestId("gif-host").screenshot({ path: join(SHOTS, `${name}.png`) });

/** The open picker and its search box lie inside the chat. */
async function fits(page: Page) {
  const wc = await box(chat(page));
  within(await box(picker(page)), wc);
  within(await box(page.locator(".gp-input")), wc);
}

/** The chat's accent tokens and the picker's, resolved to computed colours on the composer. */
const colours = (page: Page) =>
  page.getByTestId("workspace-chat-compose").evaluate((form) => {
    const probe = (value: string) => {
      const el = document.createElement("span");
      el.style.color = value;
      form.append(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    };
    return {
      wcAccent: probe("var(--wc-accent)"),
      wcAccentFg: probe("var(--wc-accent-fg)"),
      csAccent: probe("var(--cs-accent)"),
      accentTint: probe("color-mix(in oklab, var(--wc-accent) 16%, transparent)"),
    };
  });

/** `inner` lies inside `outer`, to half a pixel. */
function within(
  inner: { x: number; y: number; width: number; height: number },
  outer: typeof inner,
) {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
}

/** The WCAG contrast of `el`'s text on the first opaque background behind it. */
function contrastOf(el: Element): number {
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
  const fg = rgba(getComputedStyle(el).color);
  const lum = ([r, g, b]: number[]) => {
    const ch = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
  };
  const [a, b] = [lum(fg), lum(bg ?? [255, 255, 255])];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The 1:1 chat in the overlay's box, `w` × `h`. */
async function openDm(page: Page, o: Omit<Open, "host"> = {}) {
  const [w, h] = [o.w ?? INBOX[0], o.h ?? INBOX[1]];
  await page.setViewportSize({ width: Math.max(1200, w + 80), height: Math.max(800, h + 120) });
  const q = new URLSearchParams({
    harness: "gif-composer",
    host: "dm",
    w: String(w),
    h: String(h),
    theme: o.theme ?? "dark",
    consent: "1",
    fail: o.fail ? "1" : "0",
  });
  await page.goto(`/?${q}`);
  await expect(page.locator("html")).toHaveClass(new RegExp(o.theme ?? "dark"));
  await expect(dmGif(page)).toBeVisible();
  return page;
}
const dmGif = (page: Page) => page.getByTestId("ibx-gif");
const dmSend = (page: Page) => page.getByRole("button", { name: "Send" });
const dmComposer = (page: Page) => page.locator(".ibx-comp");
async function dmStage(page: Page) {
  await dmGif(page).click();
  await expect(picker(page)).toBeVisible();
  await search(page);
  await page.locator(".gp-grid [role=option]").first().click();
  await expect(page.locator(".ibx-gif-stage .gs")).toBeVisible();
}

/** The staged GIF's ⋯ menu inside `room`, clear of `avoid` (the 1:1's box and Send: there it
 *  opens upward over the thread), and nothing covers it. */
async function menuFits(
  page: Page,
  room: Locator = page.locator(".ibx-ov"),
  avoid: Locator[] = [page.locator(".ibx-box"), dmSend(page)],
) {
  await page.locator(".gs-more").click();
  const menu = page.locator(".gs-menu");
  await expect(menu).toBeVisible();
  const m = await box(menu);
  within(m, await box(room));
  for (const l of avoid) expect(apart(m, await box(l))).toBe(true);
  expect(
    await menu.evaluate((el) =>
      [...el.querySelectorAll("button")].every((b) => {
        const r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    ),
  ).toBe(true);
}

/** The emoji picker, opened from `button`, lies inside `room`, clear of Send, with nothing over
 *  its search box or its first emoji. */
async function emojiFits(page: Page, button: Locator, room: Locator, send: Locator) {
  await button.click();
  const ep = page.locator(".cs-emoji.ep");
  await expect(ep).toBeVisible();
  await expect(ep.locator("[data-i]").first()).toBeVisible();
  const e = await box(ep);
  within(e, await box(room));
  expect(apart(e, await box(send))).toBe(true);
  await expect(send).toBeVisible();
  expect(
    await ep.evaluate((el) =>
      [el.querySelector("input"), el.querySelector("[data-i]")].every((c) => {
        if (!c) return false;
        const r = c.getBoundingClientRect();
        return c.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    ),
  ).toBe(true);
  await columnsFit(ep);
  return e;
}

/** The grid's columns fit its width: no sideways scroll, a full first row of whole cells, and
 *  no room left for another. */
async function columnsFit(ep: Locator) {
  const fit = await ep.evaluate((el) => {
    const grid = el.querySelector<HTMLElement>(".ep-grid")!;
    const right = grid.getBoundingClientRect().left + grid.clientWidth;
    const row = [...grid.querySelector('[role="row"]')!.children];
    const cols = Number(getComputedStyle(el).getPropertyValue("--ep-cols"));
    return {
      scrolls: grid.scrollWidth > grid.clientWidth,
      clipped: row.filter((c) => c.getBoundingClientRect().right > right + 0.5).length,
      spare: right - row[row.length - 1]!.getBoundingClientRect().right,
      cell: row[0]!.getBoundingClientRect().width,
      cols,
      drawn: row.length,
    };
  });
  expect(fit.scrolls).toBe(false);
  expect(fit.clipped).toBe(0);
  expect(fit.drawn).toBe(fit.cols);
  if (fit.cols < 8) expect(fit.spare).toBeLessThan(fit.cell + 4);
}

/** The emoji sheet is modal: what it hides is inert, it has aria-modal, and Tab and Shift+Tab
 *  stay in it. */
async function emojiSheetModal(page: Page, hidden: Locator) {
  const ep = page.locator(".cs-emoji.ep");
  await expect(ep).toHaveAttribute("aria-modal", "true");
  await expect(hidden).toHaveAttribute("inert", "");
  for (const key of ["Tab", "Shift+Tab"]) {
    const seen = new Set<number>();
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press(key);
      const at = await ep.evaluate((el) =>
        [...el.querySelectorAll("*")].indexOf(document.activeElement!),
      );
      expect(at, `${key} ${i}`).toBeGreaterThanOrEqual(0);
      seen.add(at);
    }
    expect(seen.size, key).toBeGreaterThanOrEqual(3);
  }
}

/** The staged GIF's line, attribution and ⋯, and the menu's items, reach 4.5:1. */
/** With a GIF staged at 250 × 250 the room above the composer is under 88 px, so the emoji
 *  sheet covers `room` whole (composer included): its search and a full row of emoji show, with
 *  nothing over them. Esc gives the message and Send back. */
async function emojiCovers(page: Page, room: Locator, button: Locator, send: Locator) {
  await button.click();
  const ep = page.locator(".cs-emoji.ep");
  await expect(ep.locator("[data-i]").first()).toBeVisible();
  await expect(room).toHaveAttribute("data-sheet-cover", "");
  const sheet = await box(ep);
  const r = await box(room);
  expect(sheet.y, "top").toBeCloseTo(r.y, 0);
  expect(sheet.y + sheet.height, "bottom").toBeCloseTo(r.y + r.height, 0);
  within(sheet, r);
  within(await box(ep.locator("input")), sheet);
  within(await box(ep.locator("[data-i]").first()), await box(ep.locator(".ep-grid")));
  expect(
    await ep.evaluate((el) =>
      [el.querySelector("input"), ...el.querySelector("[data-i]")!.parentElement!.children].every(
        (c) => {
          if (!c) return false;
          const b = c.getBoundingClientRect();
          return c.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
        },
      ),
    ),
  ).toBe(true);
  await columnsFit(ep);
  return async () => {
    await page.keyboard.press("Escape");
    await expect(ep).toBeHidden();
    await expect(send).toBeVisible();
    await expect(send).toBeEnabled();
  };
}

async function stageContrast(page: Page) {
  for (const sel of [".gs-desc", ".gs-attr", ".gs-more"])
    expect(await contrast(page.locator(sel)), sel).toBeGreaterThanOrEqual(4.5);
  await page.locator(".gs-more").click();
  const items = page.locator(".gs-menu [role=menuitem]");
  await expect(items.first()).toBeVisible();
  for (let i = 0; i < (await items.count()); i++)
    expect(await contrast(items.nth(i)), `menu item ${i}`).toBeGreaterThanOrEqual(4.5);
  await page.keyboard.press("Escape");
  await expect(page.locator(".gs-menu")).toBeHidden();
}

/** Two boxes share no area. */
const apart = (a: Awaited<ReturnType<typeof box>>, b: typeof a) =>
  a.x + a.width <= b.x + 0.5 ||
  b.x + b.width <= a.x + 0.5 ||
  a.y + a.height <= b.y + 0.5 ||
  b.y + b.height <= a.y + 0.5;

/** The WCAG contrast of `l`'s text over the first opaque background behind it, worked out by
 *  `color-contrast.ts` from the page's computed colours. */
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
  const hex = (c: number[]) => toHexColor([c[0], c[1], c[2]]);
  const alpha = Math.round(fg[3]).toString(16).padStart(2, "0");
  return contrastRatio(compositeOver(hex(fg) + alpha, hex(bg)), hex(bg));
}

/** Type a shortcode in `field` and check the list it opens: six rows inside `room`, above
 *  `composer` and clear of `send`, every text at 4.5:1 or more, the key line only with room, and
 *  the last row reachable. Esc closes it back to the field. */
async function shortcodesFit(
  page: Page,
  o: {
    field: Locator;
    room: Locator;
    composer: Locator;
    send: Locator;
    compact: boolean;
    shot: string;
  },
) {
  await o.field.click();
  await o.field.pressSequentially(" :celebrat");
  const list = page.getByRole("listbox", { name: "Emoji matching :celebrat" });
  await expect(list.getByRole("option")).toHaveCount(6);
  const l = await box(list);
  within(l, await box(o.room));
  expect(l.y + l.height).toBeLessThanOrEqual((await box(o.composer)).y + 0.5);
  expect(apart(l, await box(o.send))).toBe(true);
  const selected = list.locator('[aria-selected="true"]');
  for (const t of [
    selected.locator(".sc-nm"),
    selected.locator(".sc-kw"),
    list.locator('[aria-selected="false"] .sc-nm').first(),
    list.locator('[aria-selected="false"] .sc-kw').first(),
  ])
    expect(await contrast(t)).toBeGreaterThanOrEqual(4.5);
  const foot = list.locator(".sc-foot");
  if (o.compact) {
    await expect(foot).toBeHidden();
    expect(Math.round((await box(selected)).height)).toBe(24);
    // A 16 px glyph, so its ink fits the 24 px row.
    await expect(selected.locator(".sc-em")).toHaveCSS("font-size", "16px");
  } else {
    await expect(foot).toBeVisible();
    expect(await contrast(foot)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(foot.locator("kbd").first())).toBeGreaterThanOrEqual(4.5);
  }
  await shot(page, o.shot);
  await page.keyboard.press("ArrowUp");
  const last = list.getByRole("option").last();
  await expect(last).toHaveAttribute("aria-selected", "true");
  within(await box(last), l);
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(o.field).toBeFocused();
  await expect(o.field).toHaveValue(/ :celebrat$/);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`1:1 chat (${theme})`, () => {
    test(`the popover sits above the composer, right-aligned, clear of Send, and a GIF sends with its alt (${theme})`, async ({
      page,
    }) => {
      await openDm(page, { theme });
      await shot(page, `dm-lone-emoji-${theme}`);
      await expect(page.locator(".ibx-lone")).toHaveText("🎉");
      await dmGif(page).click();
      await expect(page.locator(".gp-input")).toBeFocused();
      const pop = await box(picker(page));
      const comp = await box(dmComposer(page));
      within(pop, await box(page.locator(".ibx-ov")));
      expect(pop.y + pop.height).toBeCloseTo(comp.y - 4, 0);
      expect(pop.height).toBe(292);
      expect(pop.x + pop.width).toBeCloseTo(comp.x + comp.width - 10, 0);
      expect(apart(pop, await box(dmSend(page)))).toBe(true);
      await expect(page.locator(".ibx-body")).not.toHaveAttribute("data-gif-sheet");
      await search(page);
      await shot(page, `dm-picker-${theme}`);
      await page.locator(".gp-grid [role=option]").first().click();
      await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
      await expect(page.locator(".ibx-gif-stage .gs-desc")).toHaveText("Ship it");
      await expect(dmGif(page)).toHaveAccessibleName("Replace GIF");
      await shot(page, `dm-staged-${theme}`);
      await menuFits(page);
      await shot(page, `dm-staged-menu-${theme}`);
      await page.keyboard.press("Escape");
      await expect(page.locator(".gs-menu")).toBeHidden();
      // The stage is its own row above the box.
      const stage = await box(page.locator(".ibx-gif-stage"));
      expect(stage.y + stage.height).toBeLessThanOrEqual((await box(page.locator(".ibx-box"))).y);
      await dmSend(page).click();
      await expect(page.locator(".ibx-gif-stage")).toHaveCount(0);
      const sends = await page.evaluate(
        () => (window as unknown as { __gifComposerSends: unknown[] }).__gifComposerSends,
      );
      expect(sends).toEqual([
        expect.objectContaining({
          text: "",
          media: {
            url: "https://media.giphy.com/media/g0/giphy.gif",
            alt: "Ship it",
            provider: "giphy",
            providerId: "g0",
          },
        }),
      ]);
    });

    test(`250 × 250: the picker is a sheet over the thread that stops at the composer (${theme})`, async ({
      page,
    }) => {
      await openDm(page, { theme, w: 250, h: 250 });
      await dmGif(page).click();
      await search(page);
      await expect(page.locator(".ibx-body")).toHaveAttribute("data-gif-sheet", "");
      const sheet = await box(picker(page));
      const body = await box(page.locator(".ibx-body"));
      const comp = await box(dmComposer(page));
      expect(sheet.y).toBeCloseTo(body.y, 0);
      expect(sheet.y + sheet.height).toBeCloseTo(comp.y, 0);
      expect(sheet.x).toBeCloseTo(body.x, 0);
      expect(sheet.width).toBeCloseTo(body.width, 0);
      for (const l of [dmGif(page), dmSend(page)]) {
        await expect(l).toBeVisible();
        within(await box(l), comp);
        expect(apart(sheet, await box(l))).toBe(true);
      }
      expect(await dmComposer(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await shot(page, `dm-250x250-sheet-${theme}`);
    });

    test(`250 × 250 with a GIF staged: no overflow, and GIF and Send show (${theme})`, async ({
      page,
    }) => {
      await openDm(page, { theme, w: 250, h: 250 });
      await dmStage(page);
      const comp = await box(dmComposer(page));
      within(comp, await box(page.locator(".ibx-ov")));
      expect(await dmComposer(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      for (const l of [dmGif(page), dmSend(page), page.locator(".ibx-gif-stage .gs-thumb")]) {
        await expect(l).toBeVisible();
        within(await box(l), comp);
      }
      await shot(page, `dm-250x250-staged-${theme}`);
      await menuFits(page);
      await shot(page, `dm-250x250-staged-menu-${theme}`);
    });

    test(`250 × 250 with a GIF staged: the emoji sheet shows its search and a row of emoji, and covers the box too once a draft leaves under 88 px (${theme})`, async ({
      page,
    }) => {
      await openDm(page, { theme, w: 250, h: 250 });
      await dmStage(page);
      const room = page.locator("[data-gif-sheet]:has(> .ibx-comp)");
      const emoji = page.getByRole("button", { name: "Add emoji" });
      // With room to spare it stays above the box, clear of Send.
      await expect(room).not.toHaveAttribute("data-sheet-cover", "");
      const e = await emojiFits(page, emoji, room, dmSend(page));
      expect(e.y + e.height).toBeLessThanOrEqual((await box(dmComposer(page))).y + 0.5);
      await shot(page, `dm-250x250-staged-emoji-${theme}`);
      await page.keyboard.press("Escape");
      // A five-line draft leaves under 88 px: the sheet covers the thread and the box.
      await page.getByLabel("Message", { exact: true }).fill("one\ntwo\nthree\nfour\nfive");
      const close = await emojiCovers(page, room, emoji, dmSend(page));
      await shot(page, `dm-250x250-staged-emoji-cover-${theme}`);
      await close();
      await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
      await expect(page.locator(".ibx-gif-stage .gs")).toBeVisible();
    });

    for (const [w, h] of [INBOX, [250, 250]] as const) {
      test(`${w} × ${h}: the emoji picker fits above the composer, clear of Send (${theme})`, async ({
        page,
      }) => {
        await openDm(page, { theme, w, h });
        const emoji = page.getByRole("button", { name: "Add emoji" });
        // GIF, then emoji, then Send.
        expect((await box(dmGif(page))).x).toBeLessThan((await box(emoji)).x);
        expect((await box(emoji)).x).toBeLessThan((await box(dmSend(page))).x);
        const e = await emojiFits(page, emoji, page.locator(".ibx-ov"), dmSend(page));
        expect(e.y + e.height).toBeLessThanOrEqual((await box(dmComposer(page))).y + 0.5);
        expect(await contrast(page.locator(".cs-emoji.ep input"))).toBeGreaterThanOrEqual(4.5);
        await shot(page, `dm-${w}x${h}-emoji-${theme}`);
        if (h === 250) {
          // The sheet: ×, no preview footer, and modal over the thread.
          await expect(page.locator(".cs-emoji .ep-close")).toBeVisible();
          within(await box(page.locator(".cs-emoji .ep-close")), e);
          await expect(page.locator(".cs-emoji .ep-foot")).toBeHidden();
          await emojiSheetModal(page, page.locator(".ibx-body > :not(.ibx-comp)").first());
          await page.locator(".cs-emoji .ep-search input").focus();
        }
        await page.keyboard.press("Escape");
        await expect(page.locator(".cs-emoji.ep")).toBeHidden();
        await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
      });
    }

    for (const [w, h] of [INBOX, [250, 250]] as const) {
      test(`${w} × ${h}: the : shortcode list opens above the box, inside the chat, at 4.5:1 (${theme})`, async ({
        page,
      }) => {
        await openDm(page, { theme, w, h });
        await shortcodesFit(page, {
          field: page.getByLabel("Message", { exact: true }),
          room: page.locator(".ibx-ov"),
          composer: dmComposer(page),
          send: dmSend(page),
          compact: w === 250,
          shot: `dm-${w}x${h}-shortcodes-${theme}`,
        });
      });
    }

    test(`the GIF button and the hints reach 4.5:1 (${theme})`, async ({ page }) => {
      await openDm(page, { theme });
      for (const l of [
        dmGif(page),
        page.getByRole("button", { name: "Add emoji" }),
        page.locator(".ibx-comp-keys"),
        page.locator(".ibx-comp-keys kbd").first(),
        page.getByTestId("ibx-route-hint"),
      ]) {
        await expect(l).toBeVisible();
        expect(await contrast(l)).toBeGreaterThanOrEqual(4.5);
      }
      await dmStage(page);
      await stageContrast(page);
    });
  });

  test.describe(`${theme}`, () => {
    test(`the Inbox popover sits above the composer, inside the overlay, unclipped (${theme})`, async ({
      page,
    }) => {
      await open(page, { theme });
      await openPicker(page);
      await expect(page.locator(".gp-input")).toBeFocused();
      await shot(page, `inbox-open-${theme}`);
      const pop = await box(picker(page));
      const anchor = await box(page.locator(".wc-gif-anchor"));
      within(pop, await box(page.locator(".ibx-ov")));
      // 4 px above the anchor, which spans the composer inside its top border.
      expect(pop.y + pop.height).toBeCloseTo(anchor.y - 4, 0);
      expect(pop.height).toBe(292);
      expect(await page.locator(".wc").first().getAttribute("data-gif-sheet")).toBeNull();
      // Nothing covers it: near each corner, the point hits the picker.
      const hits = await picker(page).evaluate((el) => {
        const r = el.getBoundingClientRect();
        // Inside the rounded corners.
        const i = 12;
        return [
          [r.left + i, r.top + i],
          [r.right - i, r.top + i],
          [r.left + i, r.bottom - i],
          [r.right - i, r.bottom - i],
        ].every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
      });
      expect(hits).toBe(true);
      await search(page);
      await shot(page, `inbox-results-${theme}`);
      await page.locator(".gp-grid [role=option]").first().click();
      await expect(page.getByLabel("Compose message")).toBeFocused();
      await expect(page.locator(".gs-desc")).toBeVisible();
      await expect(page.locator(".wc-compose__hint")).toContainText("send");
      await shot(page, `inbox-staged-${theme}`);
      await expect(page.locator("link[data-codesense-chat]")).toHaveCount(0);
      await expect(page.getByTestId("workspace-chat-gif")).toHaveAttribute(
        "aria-label",
        "Replace GIF",
      );
    });

    test(`consent comes first, and Allow then searches once (${theme})`, async ({ page }) => {
      await open(page, { theme, consent: false });
      await openPicker(page);
      await expect(page.getByRole("button", { name: "Allow search" })).toBeVisible();
      await shot(page, `inbox-consent-${theme}`);
      await page.getByRole("button", { name: "Allow search" }).click();
      await search(page);
      const verbs = await page.evaluate(() =>
        (window as unknown as { __gifComposer: { calls: [string][] } }).__gifComposer.calls.map(
          ([v]) => v,
        ),
      );
      expect(verbs.filter((v) => v === "gifSearch")).toHaveLength(1);
      expect(verbs.indexOf("setUiState")).toBeLessThan(verbs.indexOf("gifSearch"));
    });

    test(`a failed send keeps the GIF and says why (${theme})`, async ({ page }) => {
      await open(page, { theme, fail: true });
      await stage(page);
      await page.getByLabel("Compose message").fill("Look at this");
      await page.getByTestId("workspace-chat-send").click();
      await expect(page.locator(".wc-compose__error")).toBeVisible();
      await expect(page.locator(".wc-compose__error")).toHaveAttribute("role", "alert");
      await expect(page.locator(".wc-gif-stage .gs")).toBeVisible();
      await expect(page.getByLabel("Compose message")).toHaveValue("Look at this");
      const sends = await page.evaluate(
        () =>
          (window as unknown as { __gifComposerSends: Array<Record<string, unknown>> })
            .__gifComposerSends,
      );
      expect(sends).toHaveLength(1);
      expect(sends[0]).toMatchObject({
        text: "Look at this",
        media: { provider: "giphy", providerId: "g0", alt: "Ship it" },
        team: { org: "acme", team: "crew" },
      });
      expect(await page.locator(".wc-compose__error").evaluate(contrastOf)).toBeGreaterThanOrEqual(
        4.5,
      );
      await shot(page, `inbox-failed-${theme}`);
    });

    test(`the foot text is at least 11 px and the hints reach 4.5:1 (${theme})`, async ({
      page,
    }) => {
      await open(page, { theme });
      for (const sel of [".wc-compose__hint", ".wc-compose__hint kbd", ".wc-compose__who"]) {
        const px = await page
          .locator(sel)
          .first()
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        expect(px, sel).toBeGreaterThanOrEqual(11);
      }
      for (const sel of [".wc-compose__hint", ".wc-compose__hint kbd", ".wc-compose__who"])
        expect(await page.locator(sel).first().evaluate(contrastOf), sel).toBeGreaterThanOrEqual(
          4.5,
        );
    });

    for (const host of ["inbox", "tile"] as const) {
      for (const [w, h] of SHEETS) {
        test(`${host} ${w} × ${h}: the picker is a sheet over the whole chat (${theme})`, async ({
          page,
        }) => {
          await open(page, { host, w, h, theme });
          await openPicker(page);
          await search(page);
          await expect(chat(page)).toHaveAttribute("data-gif-sheet", "");
          const sheet = await box(picker(page));
          const wc = await box(chat(page));
          for (const k of ["x", "y", "width", "height"] as const)
            expect(sheet[k], k).toBeCloseTo(wc[k], 0);
          if (host === "inbox") within(sheet, await box(page.locator(".ibx-ov")));
          else {
            within(sheet, await box(page.locator('[data-tile-body="story-chat"]')));
            const neighbour = await box(page.locator('[data-tile-body="notes"]'));
            expect(sheet.x + sheet.width).toBeLessThanOrEqual(neighbour.x + 0.5);
          }
          await shot(page, `${host}-${w}x${h}-sheet-${theme}`);
        });
      }

      test(`${host} ${POPOVER[0]} × ${POPOVER[1]}: the picker is a popover inside the chat (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: POPOVER[0], h: POPOVER[1], theme });
        await openPicker(page);
        await search(page);
        expect(await chat(page).getAttribute("data-gif-sheet")).toBeNull();
        const pop = await box(picker(page));
        const wc = await box(chat(page));
        within(pop, wc);
        // min(400px, 100% − 24px) of the chat.
        expect(pop.width).toBeCloseTo(Math.min(400, wc.width - 24), 0);
        await shot(page, `${host}-${POPOVER[0]}x${POPOVER[1]}-popover-${theme}`);
      });

      test(`${host} ${POPOVER[0]} × ${POPOVER[1]} with a GIF staged: Replace GIF opens a sheet (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: POPOVER[0], h: POPOVER[1], theme });
        await stage(page);
        await page.getByTestId("workspace-chat-gif").click();
        await expect(picker(page)).toBeVisible();
        await search(page);
        await expect(chat(page)).toHaveAttribute("data-gif-sheet", "");
        await fits(page);
        await shot(page, `${host}-${POPOVER[0]}x${POPOVER[1]}-staged-sheet-${theme}`);
      });

      test(`${host} ${STAGED_POPOVER[0]} × ${STAGED_POPOVER[1]} with a GIF staged: Replace GIF opens a popover inside the chat (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: STAGED_POPOVER[0], h: STAGED_POPOVER[1], theme });
        await stage(page);
        await page.getByTestId("workspace-chat-gif").click();
        await expect(picker(page)).toBeVisible();
        await search(page);
        expect(await chat(page).getAttribute("data-gif-sheet")).toBeNull();
        await fits(page);
        await shot(
          page,
          `${host}-${STAGED_POPOVER[0]}x${STAGED_POPOVER[1]}-staged-popover-${theme}`,
        );
      });

      test(`${host} ${POPOVER[0]} × ${POPOVER[1]} with a long draft or a send error: the picker fits (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: POPOVER[0], h: POPOVER[1], theme, fail: true });
        const draft = page.getByLabel("Compose message");
        await draft.fill(Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join("\n"));
        await openPicker(page);
        // A 160 px draft leaves the popover no room above the composer.
        await expect(chat(page)).toHaveAttribute("data-gif-sheet", "");
        await fits(page);
        await page.keyboard.press("Escape");
        // A text send that fails stays on its row in the log; a GIF send's failure shows here.
        await draft.fill("hi");
        await stage(page);
        await page.getByTestId("workspace-chat-send").click();
        await expect(page.locator(".wc-compose__error")).toBeVisible();
        await openPicker(page);
        await fits(page);
      });
    }

    for (const state of ["consent", "results"] as const) {
      test(`the sheet keeps Tab inside the picker, both ways, in its ${state} (${theme})`, async ({
        page,
      }) => {
        await open(page, { w: 250, h: 250, theme, consent: state === "results" });
        await openPicker(page);
        if (state === "results") await search(page);
        else await expect(page.getByRole("button", { name: "Allow search" })).toBeVisible();
        await expect(chat(page)).toHaveAttribute("data-gif-sheet", "");
        await expect(picker(page)).toHaveAttribute("aria-modal", "true");
        for (const key of ["Tab", "Shift+Tab"]) {
          const seen = new Set<number>();
          for (let i = 0; i < 12; i++) {
            await page.keyboard.press(key);
            // The focused element's index in the picker, or -1 outside it.
            const at = await picker(page).evaluate((el) =>
              [...el.querySelectorAll("*")].indexOf(document.activeElement!),
            );
            expect(at, `${key} ${i}`).toBeGreaterThanOrEqual(0);
            seen.add(at);
          }
          expect(seen.size, key).toBeGreaterThanOrEqual(3);
        }
      });
    }

    for (const host of ["inbox", "tile"] as const) {
      test(`${host}: Send is filled, and the GIF button's pressed tint and focus ring are the chat's accent (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, theme });
        const tokens = await colours(page);
        // The chat's accent and the picker's are one colour.
        expect(tokens.wcAccent).toBe(tokens.csAccent);
        expect(tokens.wcAccent).not.toBe("rgba(0, 0, 0, 0)");
        const gif = page.getByTestId("workspace-chat-gif");
        const send = page.getByTestId("workspace-chat-send");
        await page.getByLabel("Compose message").fill("hi");
        expect(await send.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
          tokens.wcAccent,
        );
        expect(await send.evaluate((el) => getComputedStyle(el).color)).toBe(tokens.wcAccentFg);
        await page.getByLabel("Compose message").focus();
        for (let i = 0; i < 4 && !(await gif.evaluate((el) => el === document.activeElement)); i++)
          await page.keyboard.press("Tab");
        await expect(gif).toBeFocused();
        const ring = await gif.evaluate((el) => {
          const c = getComputedStyle(el);
          return { style: c.outlineStyle, width: c.outlineWidth, color: c.outlineColor };
        });
        expect(ring).toEqual({ style: "solid", width: "2px", color: tokens.wcAccent });
        await gif.click();
        await expect(gif).toHaveAttribute("aria-expanded", "true");
        const pressed = await gif.evaluate((el) => {
          const c = getComputedStyle(el);
          return { bg: c.backgroundColor, fg: c.color };
        });
        expect(pressed.fg).toBe(tokens.wcAccent);
        expect(pressed.bg).toBe(tokens.accentTint);
      });
    }

    test(`the GIF glyph's label clears its frame's stroke (${theme})`, async ({ page }) => {
      await open(page, { theme });
      const ink = await page.getByTestId("workspace-chat-gif").evaluate((btn) => {
        const text = btn.querySelector("svg text")!;
        const rect = btn.querySelector<SVGRectElement>("svg rect")!;
        const ctx = document.createElement("canvas").getContext("2d")!;
        const c = getComputedStyle(text);
        ctx.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
        ctx.textAlign = "center";
        const m = ctx.measureText("GIF");
        const [x, y] = [Number(text.getAttribute("x")), Number(text.getAttribute("y"))];
        const half = parseFloat(getComputedStyle(rect).strokeWidth) / 2;
        const r = rect.getBBox();
        // In the glyph's 24-unit viewBox: the ink's clearance inside the frame's stroke.
        return {
          size: parseFloat(c.fontSize),
          left: x - m.actualBoundingBoxLeft - (r.x + half),
          right: r.x + r.width - half - (x + m.actualBoundingBoxRight),
          top: y - m.actualBoundingBoxAscent - (r.y + half),
          bottom: r.y + r.height - half - (y + m.actualBoundingBoxDescent),
        };
      });
      expect(ink.size).toBe(10);
      for (const k of ["left", "right", "top", "bottom"] as const)
        expect(ink[k], k).toBeGreaterThan(0.5);
    });

    test(`the GIF button's focus and pressed states, and a filled Send (${theme})`, async ({
      page,
    }) => {
      await open(page, { theme });
      const gif = page.getByTestId("workspace-chat-gif");
      const send = page.getByTestId("workspace-chat-send");
      await page.getByLabel("Compose message").fill("hi");
      expect(await send.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
        "rgba(0, 0, 0, 0)",
      );
      await page.getByLabel("Compose message").focus();
      for (let i = 0; i < 4 && !(await gif.evaluate((el) => el === document.activeElement)); i++)
        await page.keyboard.press("Tab");
      await expect(gif).toBeFocused();
      await expect(gif).toHaveAttribute("aria-expanded", "false");
      await shot(page, `inbox-gif-focused-${theme}`);
      await gif.click();
      await expect(gif).toHaveAttribute("aria-expanded", "true");
      // The pressed state, without the focus ring: focus is on the picker's search.
      await expect(page.locator(".gp-input")).toBeFocused();
      await shot(page, `inbox-gif-pressed-${theme}`);
    });

    for (const host of ["inbox", "tile"] as const) {
      test(`${host} 250 × 250: the emoji picker is a modal sheet over the chat that stops at the composer (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: 250, h: 250, theme });
        const emoji = page.getByRole("button", { name: "Add emoji" });
        const send = page.getByTestId("workspace-chat-send");
        expect(await contrast(emoji)).toBeGreaterThanOrEqual(4.5);
        await emoji.click();
        const ep = page.locator(".cs-emoji.ep");
        await expect(ep.locator("[data-i]").first()).toBeVisible();
        await expect(chat(page)).toHaveAttribute("data-gif-sheet", "");
        const sheet = await box(ep);
        const wc = await box(chat(page));
        const compose = await box(page.getByTestId("workspace-chat-compose"));
        for (const k of ["x", "y", "width"] as const) expect(sheet[k], k).toBeCloseTo(wc[k], 0);
        expect(sheet.y + sheet.height).toBeCloseTo(compose.y, 0);
        for (const l of [emoji, send]) {
          await expect(l).toBeVisible();
          expect(apart(sheet, await box(l))).toBe(true);
        }
        // Too short for the tabs and a heading: the search and one row of emoji, scrolling.
        await expect(ep.locator(".ep-close")).toBeVisible();
        within(await box(ep.locator(".ep-close")), sheet);
        await expect(ep.locator(".ep-foot")).toBeHidden();
        const first = await box(ep.locator("[data-i]").first());
        within(first, await box(ep.locator(".ep-grid")));
        await columnsFit(ep);
        await expect(ep.locator("input")).toBeFocused();
        await shot(page, `${host}-250x250-emoji-${theme}`);
        await emojiSheetModal(page, page.locator(".wc > :not(.wc-compose)").first());
        await page.keyboard.press("Escape");
        await expect(ep).toBeHidden();
        await expect(page.getByLabel("Compose message")).toBeFocused();
        await expect(page.locator(".wc [inert]")).toHaveCount(0);
        // × closes it too, back to the message.
        await emoji.click();
        await ep.locator(".ep-close").click();
        await expect(ep).toBeHidden();
        await expect(page.getByLabel("Compose message")).toBeFocused();
      });

      test(`${host} 250 × 250 with a GIF staged: its menu fits the chat, and the stage reaches 4.5:1 (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: 250, h: 250, theme });
        await stage(page);
        await expect(page.locator(".wc-gif-stage .gs")).toBeVisible();
        await shot(page, `${host}-250x250-staged-${theme}`);
        await stageContrast(page);
        await menuFits(page, chat(page), []);
        await shot(page, `${host}-250x250-staged-menu-${theme}`);
      });

      test(`${host} 250 × 250 with a GIF staged: the emoji sheet covers the chat, with its search and a row of emoji (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: 250, h: 250, theme });
        await stage(page);
        const close = await emojiCovers(
          page,
          chat(page),
          page.getByRole("button", { name: "Add emoji" }),
          page.getByTestId("workspace-chat-send"),
        );
        await shot(page, `${host}-250x250-staged-emoji-${theme}`);
        await close();
        await expect(page.getByLabel("Compose message")).toBeFocused();
        await expect(page.locator(".wc-gif-stage .gs")).toBeVisible();
      });

      for (const [w, h] of [[250, 250], POPOVER] as const) {
        test(`${host} ${w} × ${h}: the : shortcode list opens above the composer, inside the chat, at 4.5:1 (${theme})`, async ({
          page,
        }) => {
          await open(page, { host, w, h, theme });
          await shortcodesFit(page, {
            field: page.getByLabel("Compose message"),
            room: chat(page),
            composer: page.getByTestId("workspace-chat-compose"),
            send: page.getByTestId("workspace-chat-send"),
            compact: w === 250,
            shot: `${host}-${w}x${h}-shortcodes-${theme}`,
          });
        });
      }

      test(`${host} 250 × 250 with an error: no overflow, and the GIF button, error and Send all show (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: 250, h: 250, theme, fail: true });
        // A text send that fails stays on its row in the log; a GIF send's failure shows here.
        await stage(page);
        await page.getByTestId("workspace-chat-send").click();
        const error = page.locator(".wc-compose__error");
        await expect(error).toBeVisible();
        await expect(page.locator(".wc-compose__hint")).toBeHidden();
        const compose = page.getByTestId("workspace-chat-compose");
        expect(await compose.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        const c = await box(compose);
        for (const l of [
          page.getByTestId("workspace-chat-gif"),
          error,
          page.getByTestId("workspace-chat-send"),
        ]) {
          await expect(l).toBeVisible();
          within(await box(l), c);
        }
        await shot(page, `${host}-250x250-error-${theme}`);
      });
    }
  });
}
