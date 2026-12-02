// SPDX-License-Identifier: MIT
import { test as base } from "../../../support/quarantine-playwright";

export { expect, type Page } from "../../../support/quarantine-playwright";

/**
 * Whether a tile spec's terminals draw on the DOM renderer: WebKit on a Linux host.
 *
 * This is a CI-speed workaround, not the app's rule. The app picks from the page's
 * `navigator.platform` (`terminal-manager.ts` `appRendererDeps`), and the `Desktop Safari` device
 * reads as a Mac on any host, so on the GPU-less Linux runner WebKit took WebGL, drawn in
 * software at 2x: a frame a second, and every stable wait and frame wait ran seconds long. So
 * the host decides here, on purpose, not `navigator.platform`. On a Mac host WebKit keeps the
 * app's WebGL, and Chromium's device reads as Windows, so it keeps WebGL on any host.
 */
export const domRendererHost = (browserName: string, platform: string = process.platform) =>
  browserName === "webkit" && platform === "linux";

/**
 * Every tile spec that draws a terminal imports `test` from here rather than from
 * `quarantine-playwright`, so the renderer override is set in one place
 * (`scripts/tile-tags.mjs` checks it).
 */
export const test = base.extend<{ domRenderer: boolean }>({
  domRenderer: [
    // On the context, so a second page or a popup draws on the same renderer.
    async ({ context, browserName }, use) => {
      const dom = domRendererHost(browserName);
      if (dom) {
        await context.addInitScript(() => {
          window.__CODESENSE_TERMINAL_RENDERER__ = "dom";
        });
      }
      await use(dom);
    },
    { auto: true },
  ],
});
