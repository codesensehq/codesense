// SPDX-License-Identifier: MIT
import { expect, test, type Frame, type Page } from "../support/quarantine-playwright";
import { viewerScript } from "../support/page-shim";

// Tab cycles inside a tile's page and never walks out into the host: a real engine, because the
// browser's own focus order is what would carry it out of the frame.
const shim = viewerScript("LINK_INTERCEPTOR_JS");

const doc = `<!doctype html><body>
<button id="one">one</button><input id="two" aria-label="two"><button id="three">three</button>
<script>${shim.replace(/<\/script/gi, "<\\/script")}</script></body>`;

async function load(page: Page): Promise<Frame> {
  await page.setContent(
    `<textarea id="before"></textarea><iframe id="doc"></iframe><textarea id="after"></textarea>`,
  );
  await page.evaluate((html) => {
    (document.getElementById("doc") as HTMLIFrameElement).srcdoc = html;
  }, doc);
  const frame = await (await page.waitForSelector("#doc")).contentFrame();
  if (!frame) throw new Error("doc frame missing");
  await frame.waitForSelector("#three");
  return frame;
}

const focused = (frame: Frame) => frame.evaluate(() => document.activeElement?.id ?? "");
const hostFocused = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");

test("Tab from the last control wraps to the first, and Shift+Tab from the first to the last", async ({
  page,
}) => {
  const frame = await load(page);
  await frame.focus("#three");
  await page.keyboard.press("Tab");
  expect(await focused(frame)).toBe("one");
  expect(await hostFocused(page)).toBe("doc");
  await page.keyboard.press("Shift+Tab");
  expect(await focused(frame)).toBe("three");
  expect(await hostFocused(page)).toBe("doc");
  // Between the ends too, every control in order, buttons included (WebKit's own order skips them).
  await page.keyboard.press("Shift+Tab");
  expect(await focused(frame)).toBe("two");
  await page.keyboard.press("Tab");
  expect(await focused(frame)).toBe("three");
});

test("cycling the page many times never reaches the host's controls", async ({ page }) => {
  const frame = await load(page);
  await frame.focus("#one");
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("Tab");
    expect(await hostFocused(page)).toBe("doc");
  }
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await hostFocused(page)).toBe("doc");
  }
  expect(["one", "two", "three"]).toContain(await focused(frame));
});
