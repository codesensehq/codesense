// SPDX-License-Identifier: MIT
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

// The story chat's GIF picker in the app (`?harness=gif-composer`): the real composer and kit
// picker on a recording fake adapter, in the chat overlay's box and in a tile beside a
// neighbour. It checks the popover and sheet forms at each size, the foot text, and the 250 px
// form with an error, and writes screenshots to GIF_SHOTS_DIR (test-results by default).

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

for (const theme of ["light", "dark"] as const) {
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
      await expect(page.locator(".gs-in")).toBeFocused();
      await expect(page.locator(".wc-compose__hint")).toContainText("go to your message");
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
    }

    for (const host of ["inbox", "tile"] as const) {
      test(`${host} 250 × 250 with an error: no overflow, and the GIF button, error and Send all show (${theme})`, async ({
        page,
      }) => {
        await open(page, { host, w: 250, h: 250, theme, fail: true });
        await page.getByLabel("Compose message").fill("hi");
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
