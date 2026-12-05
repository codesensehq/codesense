// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

// The story chat in the app (`?harness=gif-composer`, whose senders hold the builder and reviewer
// roles): each sender's face is drawn at a size the chat's own width picks (under 360px 20px, up to
// 640px 28px, over 640px 48px), and each name carries its role as a label.

const WIDTHS: Array<[number, number]> = [
  [300, 20],
  [500, 28],
  [700, 48],
];

for (const [width, face] of WIDTHS) {
  test(`a ${width}px chat draws ${face}px faces and role labels @p0`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 900 });
    const q = new URLSearchParams({ harness: "gif-composer", w: String(width), h: "640" });
    await page.goto(`/?${q}`);
    await expect(page.getByTestId("workspace-chat-message").first()).toBeVisible();

    // The first message of each run carries a face and a role label.
    const lead = page.locator(".wc-msg--lead").first();
    await expect
      .poll(async () => Math.round((await lead.locator(".ag-face").boundingBox())?.width ?? 0))
      .toBe(face);
    await expect(lead.getByTestId("workspace-chat-role")).toHaveText("builder");
    await expect(page.getByTestId("workspace-chat-role").nth(1)).toHaveText("reviewer");
  });
}

test("a chat resized across a breakpoint redraws its faces @p0", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/?harness=gif-composer&w=300&h=640");
  const face = page.locator(".wc-msg--lead .ag-face").first();
  await expect(face).toBeVisible();
  await expect.poll(async () => Math.round((await face.boundingBox())?.width ?? 0)).toBe(20);
  await page.evaluate(() =>
    (
      window as unknown as { __gifComposer: { size: (w: number, h: number) => void } }
    ).__gifComposer.size(700, 640),
  );
  await expect.poll(async () => Math.round((await face.boundingBox())?.width ?? 0)).toBe(48);
});
