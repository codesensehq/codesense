// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { caretToDocStart } from "./fixtures/editor-keys";
import { docKey, docPath, openFileTiles, shownFrame } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A code file's tile is its editor: it saves itself, reads its language, cursor, indentation and
 * encoding in a status line under the body, has no Rendered · Source switch, and keeps a binary
 * file read-only with its message.
 */

const MAIN = docKey("src/main.ts");
const BLOB = docKey("src/blob.bin.ts");
const FILES = {
  "src/main.ts": 'export const greeting = "compass rose";\n  const x = 1;\n',
  "src/blob.bin.ts": "head\u0000tail\n",
};

/** Records the writes the editor makes, and lets them land. */
const recordWrites = (page: Parameters<typeof openFileTiles>[0]) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __writes: { path: string; content: string }[];
      __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown, o?: unknown) => Promise<unknown> };
    };
    w.__writes = [];
    const internals = w.__TAURI_INTERNALS__;
    const invoke = internals.invoke.bind(internals);
    internals.invoke = (cmd, args, options) => {
      if (cmd !== "write_content_file") return invoke(cmd, args, options);
      const a = args as { path?: string; filePath?: string; content: string };
      w.__writes.push({ path: a.path ?? a.filePath ?? "", content: a.content });
      return Promise.resolve();
    };
  });

test("a code tile is editable and saves itself, with its status line and no mode switch @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(MAIN), FILES);
  await recordWrites(page);
  const frame = shownFrame(page, MAIN);
  await expect(frame.locator(".cm-content")).toContainText("compass rose", { timeout: 30_000 });
  await expect(frame.getByRole("radio")).toHaveCount(0);

  const status = frame.getByTestId("code-status-line");
  await expect(status).toContainText("TypeScript");
  await expect(status).toContainText("Ln 1, Col 1");
  await expect(status).toContainText("Spaces: 2");
  await expect(status).toContainText("UTF-8");

  await frame.locator(".cm-content").click();
  await caretToDocStart(page);
  await page.keyboard.type("// hi\n");
  await expect(status).toContainText("Ln 2, Col 1");
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute(
    "data-state",
    /edited|saving|saved/,
  );
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute("data-state", "saved", {
    timeout: 10_000,
  });
  const writes = await page.evaluate(
    () => (window as unknown as { __writes: { content: string }[] }).__writes,
  );
  expect(writes.at(-1)?.content.startsWith("// hi\nexport const greeting")).toBe(true);
});

test("a binary file in a code tile stays read-only with its message @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(BLOB), FILES);
  const frame = shownFrame(page, BLOB);
  await expect(frame.getByTestId("code-view-binary")).toContainText("Binary file — no preview", {
    timeout: 30_000,
  });
  await expect(frame.locator(".cm-content")).toHaveCount(0);
  await expect(frame.getByTestId("file-save-state")).toHaveText("Read only");
  await expect(frame.getByTestId("code-status-line")).toHaveCount(0);
});

const ORG = "codesense/docs";
const TEAM = "getting-started";

test("a clean code tile reloads on an outside write and flashes the changed line for 3 s @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(MAIN), FILES);
  const path = docPath("src/main.ts");
  const outside = 'export const greeting = "north star";\n  const x = 1;\n';
  await page.evaluate(
    ([path, text]) => {
      const w = window as unknown as {
        __disk: Record<string, string>;
        __TAURI_INTERNALS__: {
          invoke: (c: string, a?: Record<string, unknown>, o?: unknown) => Promise<unknown>;
        };
      };
      w.__disk = { [path]: text };
      const internals = w.__TAURI_INTERNALS__;
      const invoke = internals.invoke.bind(internals);
      internals.invoke = (cmd, args, options) =>
        cmd === "read_file" && typeof args?.path === "string" && args.path in w.__disk
          ? Promise.resolve(w.__disk[args.path])
          : invoke(cmd, args, options);
    },
    [path, FILES["src/main.ts"]] as const,
  );
  const frame = shownFrame(page, MAIN);
  await expect(frame.locator(".cm-content")).toContainText("compass rose", { timeout: 30_000 });
  await expect(frame.locator(".cm-outside-flash-line")).toHaveCount(0);
  await writeOutside(page, path, outside);
  await expect(frame.locator(".cm-content")).toContainText("north star");
  const flashed = frame.locator(".cm-outside-flash-line");
  await expect(flashed).toHaveCount(1);
  await expect(flashed).toContainText("north star");
  await expect(flashed).toHaveCount(0, { timeout: 6000 });
  await expect(frame.getByTestId("file-tile-updated")).toBeVisible();
});

/** Something else writes the file: the disk changes and the app is told, as its watcher does. */
const writeOutside = (page: Page, path: string, text: string) =>
  page.evaluate(
    async ([path, text, org, team]) => {
      (window as unknown as { __disk: Record<string, string> }).__disk[path] = text;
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
    [path, text, ORG, TEAM] as const,
  );

test("a dirty code tile shows the outside-change bar, holds autosave, and Keep mine saves over it @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(MAIN), FILES);
  const path = docPath("src/main.ts");
  const outside = 'export const greeting = "north star";\n  const x = 1;\n';
  await page.evaluate(
    ([path, text]) => {
      const w = window as unknown as {
        __disk: Record<string, string>;
        __writes: { path: string; content: string }[];
        __TAURI_INTERNALS__: {
          invoke: (c: string, a?: Record<string, unknown>, o?: unknown) => Promise<unknown>;
        };
      };
      w.__disk = { [path]: text };
      w.__writes = [];
      const internals = w.__TAURI_INTERNALS__;
      const invoke = internals.invoke.bind(internals);
      internals.invoke = (cmd, args, options) => {
        const p = args?.path;
        if (typeof p === "string" && p in w.__disk) {
          if (cmd === "read_file") return Promise.resolve(w.__disk[p]);
          if (cmd === "write_content_file") {
            const content = String(args?.content);
            w.__disk[p] = content;
            w.__writes.push({ path: p, content });
            return Promise.resolve();
          }
        }
        return invoke(cmd, args, options);
      };
    },
    [path, FILES["src/main.ts"]] as const,
  );
  const frame = shownFrame(page, MAIN);
  const writes = () =>
    page.evaluate(() => (window as unknown as { __writes: { content: string }[] }).__writes);
  await expect(frame.locator(".cm-content")).toContainText("compass rose", { timeout: 30_000 });
  await frame.locator(".cm-content").click();
  await caretToDocStart(page);
  await page.keyboard.type("// mine\n");
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute("data-state", "edited");

  // The outside write lands inside autosave's second: the same thin bar as every file tile.
  await writeOutside(page, path, outside);
  const bar = frame.getByTestId("outside-change-bar");
  await expect(bar).toContainText("outside CodeSense");
  await expect(bar.getByRole("button", { name: "Review changes" })).toBeVisible();
  await expect(frame.getByTestId("worktree-stale-banner")).toHaveCount(0);

  // Autosave waits: well past its second, nothing is written and the disk is theirs.
  await page.waitForTimeout(2500);
  expect(await writes()).toHaveLength(0);
  await expect(bar).toBeVisible();

  await bar.getByRole("button", { name: "Keep mine" }).click();
  await expect
    .poll(async () => (await writes()).at(-1)?.content ?? "")
    .toContain("// mine\nexport const greeting");
  await expect(bar).toHaveCount(0);
});
