// SPDX-License-Identifier: MIT
import { defineConfig, devices } from "@playwright/test";

/**
 * Layout specs against the frontend mock backend (`pnpm dev:mock`, see
 * src/app/mock/README.md) — real browser geometry, no Rust. Starts its own
 * mock vite on `PORT` (default 5198, never the shared :1420) unless one is
 * already up there; or point `BASE_URL` at a server you started yourself.
 *
 *   npm run test:e2e:mock              # self-hosted on :5198
 *   PORT=5311 npm run test:e2e:mock    # another free port
 *
 * A server already on the port must belong to this worktree (checked via the dev-only
 * `/__cs-worktree` marker, SV-PBF-163); a foreign or unverifiable one fails the run. Stop it,
 * change `PORT`, or start your own server and set `BASE_URL` to it.
 */
const PORT = Number(process.env.PORT ?? 5198);
const BASE_URL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  globalSetup: "./scripts/playwright-guard-mock.ts",
  testDir: "./tests/e2e-mock",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 60_000,
  },
  timeout: 90_000,
  // A cold boot on a CI runner can take longer than the 5 s default to draw its first view:
  // assertions wait as long as actions do there.
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  // Tile specs (tests/e2e-mock/tiles/, see its README) run on both engines in their own projects;
  // the older projects leave them alone. Only `.spec.ts` files are specs, not the probe's fixtures.
  projects: [
    { name: "chromium", testIgnore: /tiles\//, use: { ...devices["Desktop Chrome"] } },
    {
      name: "webkit",
      testMatch: /(?:agent-list-qa-live|pane-save|perf-baseline|status-line\.axe)\.spec\.ts/,
      testIgnore: /tiles\//,
      use: { ...devices["Desktop Safari"] },
    },
    {
      name: "tiles-webkit",
      testMatch: /tiles\/.*\.spec\.ts$/,
      use: { ...devices["Desktop Safari"] },
    },
    {
      name: "tiles-chromium",
      testMatch: /tiles\/.*\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"] },
    },
    // The tiles specs that the bottom slot must not change, run again with its setting on: the
    // mock reads `mock.tilesBottomSlot`, so their `/?tiles=on` URLs stay as they are. (The bottom
    // slot's own spec, and the Foreman's landing in it, turn it on themselves in the projects above.)
    {
      name: "tiles-bottom-slot-chromium",
      testMatch:
        /tiles\/(?:bottom-slot-label|strip-a11y|terminal-one-copy|tile-drag-terminal|tile-drag-workspace-tab|story-header-row|named-workspace-header|strip-close|agent-open|file-tile\.open-focuses|foreman-bottom-slot|right-slot|live-agents)\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        storageState: {
          cookies: [],
          origins: [
            {
              origin: new URL(BASE_URL).origin,
              localStorage: [{ name: "mock.tilesBottomSlot", value: "on" }],
            },
          ],
        },
      },
    },
    // Main's content area as the workspace slot (`mock.tilesMainWorkspace`, which needs the bottom
    // slot): its own spec, the bottom slot's (whose foreground is now main's), and the shared specs
    // the bottom slot's project runs, whose tiles, header and strip now draw in main; and the
    // Foreman's landing, which lands in main.
    {
      name: "tiles-main-workspace-chromium",
      testMatch:
        /tiles\/(?:main-workspace|terminal-one-copy|bottom-slot|tile-drag-terminal|story-header-row|named-workspace-header|strip-close|agent-open|file-tile\.open-focuses|foreman-workspace|agent-flip-main-slot|agent-tile-chat-bottom|nav-stays-put|panes-leave-nav|live-agents)\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        storageState: {
          cookies: [],
          origins: [
            {
              origin: new URL(BASE_URL).origin,
              localStorage: [
                { name: "mock.tilesBottomSlot", value: "on" },
                { name: "mock.tilesMainWorkspace", value: "on" },
              ],
            },
          ],
        },
      },
    },
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `pnpm run dev:mock --port ${PORT} --strictPort`,
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
