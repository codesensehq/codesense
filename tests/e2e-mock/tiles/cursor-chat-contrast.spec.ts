// SPDX-License-Identifier: MIT
// The chat at an agent's cursor keeps its contrast over any page: drawn on an opaque surface from
// the app's own theme (light and dark), with a 1 px border and a soft shadow so its edge reads on
// white, black and a busy page alike; every line of its text meets WCAG AA (4.5:1) on what is
// behind it; and the reply box shows a visible focus ring. The real view is drawn in the running
// app over three backdrops, collapsed and open.
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";

const STAGE = "/tests/e2e-mock/tiles/fixtures/cursor-chat-stage.tsx";

test.beforeEach(({ page }) => skipForemanLanding(page));

async function open(page: Page, scheme: "light" | "dark") {
  await page.setViewportSize({ width: 1400, height: 760 });
  await page.goto("/?tiles=on");
  // The stage's first import can make the dev server optimise a dependency and reload the page:
  // then it is drawn again on the new page.
  for (let attempt = 1; ; attempt++) {
    try {
      await expect
        .poll(() =>
          page.evaluate(() => Boolean(window.__stores?.useViewerStore.getState().stateLoaded)),
        )
        .toBe(true);
      await page.evaluate(
        async ([path, scheme]) => (await import(/* @vite-ignore */ path)).stage(scheme),
        [STAGE, scheme] as const,
      );
      await expect(page.locator("[data-cursor-chat]")).toHaveCount(6);
      // Its fade-in is over: what is measured is what stays on screen.
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
      );
      return;
    } catch (error) {
      if (attempt >= 3 || !/context was destroyed|navigation/i.test(String(error))) throw error;
      await page.waitForLoadState("load");
    }
  }
}

type Finding = { chat: string; what: string; ratio: number; fg: string; bg: string };

/** Each chat's surface, edge and text, read as the person sees them. */
function audit(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    // Any CSS colour (oklch, color-mix, …) as sRGB with alpha, through a pixel.
    const rgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const lum = ([r, g, b]: number[]) => {
      const c = [r!, g!, b!].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    // What is behind `el`: the nearest opaque background up its tree, with any translucent ones
    // over it composited in.
    const behind = (el: Element): number[] => {
      const layers: number[][] = [];
      for (let at: Element | null = el; at; at = at.parentElement) {
        const c = rgba(getComputedStyle(at).backgroundColor);
        if (c[3] === 0) continue;
        layers.push(c);
        if (c[3] === 1) break;
      }
      let out = [255, 255, 255];
      for (const [r, g, b, a] of layers.reverse())
        out = [r!, g!, b!].map((v, i) => v * a! + out[i]! * (1 - a!));
      return out;
    };
    const findings: Array<{ chat: string; what: string; ratio: number; fg: string; bg: string }> =
      [];
    const surfaces: Array<{
      chat: string;
      alpha: number;
      opacity: number;
      border: string;
      shadow: string;
    }> = [];
    for (const chat of document.querySelectorAll<HTMLElement>("[data-cursor-chat]")) {
      const id = chat.dataset.cursorChat!;
      const style = getComputedStyle(chat);
      // As drawn: its own opacity and every ancestor's.
      let opacity = 1;
      for (let at: Element | null = chat; at; at = at.parentElement)
        opacity *= parseFloat(getComputedStyle(at).opacity);
      surfaces.push({
        chat: id,
        alpha: rgba(style.backgroundColor)[3],
        opacity,
        border: `${style.borderTopWidth} ${style.borderTopStyle}`,
        shadow: style.boxShadow,
      });
      // Every element that draws text of its own. The face's initials are the agent's mark in
      // its own colour (its name beside it is the text), so they are not read as text here.
      for (const el of chat.querySelectorAll<HTMLElement>("*")) {
        if (el.closest(".ag-face")) continue;
        const own = [...el.childNodes].some(
          (n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== "",
        );
        if (!own) continue;
        const fg = rgba(getComputedStyle(el).color);
        const bg = behind(el);
        const seen = fg.slice(0, 3).map((v, i) => v * fg[3]! + bg[i]! * (1 - fg[3]!));
        findings.push({
          chat: id,
          what: `${el.tagName.toLowerCase()}.${el.className} "${el.textContent!.trim().slice(0, 24)}"`,
          ratio: Math.round(ratio(seen, bg) * 100) / 100,
          fg: getComputedStyle(el).color,
          bg: `rgb(${bg.map(Math.round).join(",")})`,
        });
      }
      // The reply box's placeholder is text too.
      const box = chat.querySelector("textarea")!;
      const placeholder = rgba(getComputedStyle(box, "::placeholder").color);
      const boxBg = behind(box);
      findings.push({
        chat: id,
        what: "placeholder",
        ratio:
          Math.round(
            ratio(
              placeholder
                .slice(0, 3)
                .map((v, i) => v * placeholder[3]! + boxBg[i]! * (1 - placeholder[3]!)),
              boxBg,
            ) * 100,
          ) / 100,
        fg: getComputedStyle(box, "::placeholder").color,
        bg: `rgb(${boxBg.map(Math.round).join(",")})`,
      });
    }
    return { findings, surfaces };
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`keeps its contrast over white, black and a busy page, ${scheme} theme @p1`, async ({
    page,
  }, info) => {
    await open(page, scheme);
    const { findings, surfaces } = await audit(page);
    for (const s of surfaces) {
      // Opaque, so no page bleeds through; a hairline edge and a shadow.
      expect(s.alpha, s.chat).toBe(1);
      expect(s.opacity, s.chat).toBe(1);
      expect(s.border, s.chat).toBe("1px solid");
      expect(s.shadow, s.chat).not.toBe("none");
    }
    const weak = findings.filter((f: Finding) => f.ratio < 4.5);
    expect(weak, JSON.stringify(weak, null, 1)).toEqual([]);
    // The surface is the same over every page: the theme's, never the page's.
    const bgs = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("[data-cursor-chat]")].map(
        (c) => getComputedStyle(c).backgroundColor,
      ),
    );
    expect(new Set(bgs).size).toBe(1);
    await page.screenshot({ path: info.outputPath(`cursor-chat-${scheme}.png`) });
  });
}

test("the reply box shows a visible focus ring @p1", async ({ page }) => {
  await open(page, "light");
  const box = page.locator('[data-cursor-chat="white-open"] textarea');
  await box.focus();
  const ring = await box.evaluate((el) => {
    const s = getComputedStyle(el);
    return { width: parseFloat(s.outlineWidth), style: s.outlineStyle };
  });
  expect(ring.style).not.toBe("none");
  expect(ring.width).toBeGreaterThanOrEqual(2);
});
