// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, docPath, openFileTiles, shownFrame } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A file changed outside the app, with real timing (no fake clock). A clean tile reloads in place
 * with a tint and an "Updated by … outside CodeSense" footer. A dirty tile shows the bar instead,
 * autosave holds while it shows (the outside text stays on disk past autosave's second), and
 * Keep mine then saves over it.
 */

const NOTE = docKey("note.md");
const PATH = docPath("note.md");
const ORG = "codesense/docs";
const TEAM = "getting-started";
const START = "# Note\n\nThe first paragraph.\n";
const OUTSIDE = "# Note\n\nWritten from outside.\n";
const MINE = "Mine ";

type Disk = { disk: Record<string, string>; writes: { path: string; content: string }[] };
type DiskWindow = Window & { __fs: Disk };

/** A disk the page owns: reads answer from it, the app's writes land on it and are recorded. */
async function installDisk(page: Page) {
  await page.evaluate(
    ([path, text]) => {
      const w = window as unknown as DiskWindow & {
        __TAURI_INTERNALS__: {
          invoke: (c: string, a?: Record<string, unknown>, o?: unknown) => Promise<unknown>;
        };
      };
      w.__fs = { disk: { [path]: text }, writes: [] };
      const internals = w.__TAURI_INTERNALS__;
      const invoke = internals.invoke.bind(internals);
      internals.invoke = (cmd, args, options) => {
        const p = args?.path;
        if (typeof p === "string" && p in w.__fs.disk) {
          if (cmd === "read_file") return Promise.resolve(w.__fs.disk[p]);
          if (cmd === "write_content_file") {
            const content = String(args?.content);
            w.__fs.disk[p] = content;
            w.__fs.writes.push({ path: p, content });
            return Promise.resolve();
          }
        }
        return invoke(cmd, args, options);
      };
    },
    [PATH, START] as const,
  );
}

/** Something else writes the file: the disk changes and the app is told, as its watcher does. */
const writeOutside = (page: Page, text: string) =>
  page.evaluate(
    async ([path, text, org, team]) => {
      (window as unknown as DiskWindow).__fs.disk[path] = text;
      const { useFileRefreshStore } = await import(
        /* @vite-ignore */ "/src/shared/stores/file-refresh-store.ts"
      );
      const { teamAllContextId } = await import(
        /* @vite-ignore */ "/src/shared/lib/context-model.ts"
      );
      useFileRefreshStore
        .getState()
        .bumpFileRefresh(teamAllContextId(org, team) as string, new Set([path]));
    },
    [PATH, text, ORG, TEAM] as const,
  );

const fs = (page: Page) => page.evaluate(() => (window as unknown as DiskWindow).__fs);

async function open(page: Page) {
  await openFileTiles(page, leaf(NOTE), { "note.md": START });
  await installDisk(page);
  await expect(shownFrame(page, NOTE).getByText("The first paragraph.")).toBeVisible({
    timeout: 30_000,
  });
}

test("a clean Markdown tile reloads in place, tinted, with an Updated by footer @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const frame = shownFrame(page, NOTE);
  await writeOutside(page, OUTSIDE);
  await expect(frame.getByText("Written from outside.")).toBeVisible();
  await expect(frame.getByText("The first paragraph.")).toHaveCount(0);
  await expect(frame.locator("[data-outside-flash]")).toHaveCount(1);
  await expect(frame.getByTestId("file-tile-updated")).toHaveText(
    /^Updated by outside CodeSense · just now$/,
  );
  await expect(frame.getByTestId("outside-change-bar")).toHaveCount(0);
  // The tint is three seconds, then the footer stays.
  await expect(frame.locator("[data-outside-flash]")).toHaveCount(0, { timeout: 6000 });
  await expect(frame.getByTestId("file-tile-updated")).toBeVisible();
});

test("a dirty tile shows the bar, holds autosave past a second, and Keep mine saves over it @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const frame = shownFrame(page, NOTE);
  await frame.getByRole("radio", { name: "Source" }).click();
  await expect(frame.locator(".cm-content")).toContainText("The first paragraph.");
  await frame.locator(".cm-content").click();
  await page.keyboard.press("Home");
  await page.keyboard.type(MINE);
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute("data-state", "edited");

  // The outside write lands inside autosave's second.
  await writeOutside(page, OUTSIDE);
  await expect(frame.getByTestId("outside-change-bar")).toContainText("outside CodeSense");
  await expect(frame.getByRole("button", { name: "Review changes" })).toBeVisible();

  // Autosave waits: well past its second, the disk is still the outside version.
  await page.waitForTimeout(2500);
  const held = await fs(page);
  expect(held.disk[PATH]).toBe(OUTSIDE);
  expect(held.writes).toHaveLength(0);
  await expect(frame.getByTestId("outside-change-bar")).toBeVisible();

  await frame.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(async () => (await fs(page)).disk[PATH]).toContain(MINE);
  await expect(frame.getByTestId("outside-change-bar")).toHaveCount(0);
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute("data-state", /saving|saved/);
});

test("a clean tile in Source flashes the changed lines for 3 s, and no others @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const frame = shownFrame(page, NOTE);
  await frame.getByRole("radio", { name: "Source" }).click();
  await expect(frame.locator(".cm-content")).toContainText("The first paragraph.");
  await expect(frame.locator(".cm-outside-flash-line")).toHaveCount(0);
  await writeOutside(page, OUTSIDE);
  await expect(frame.locator(".cm-content")).toContainText("Written from outside.");
  const flashed = frame.locator(".cm-outside-flash-line");
  await expect(flashed).toHaveCount(1);
  await expect(flashed).toHaveText("Written from outside.");
  await expect(flashed).toHaveCount(0, { timeout: 6000 });
  await expect(frame.getByTestId("outside-change-bar")).toHaveCount(0);
});
