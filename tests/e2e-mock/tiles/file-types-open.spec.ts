// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

import { plainDocx } from "../../fixtures/file-apps/docx";
import { pdfWithPhoto } from "../../fixtures/file-apps/pdf";
import { budgetXlsx } from "../../fixtures/file-apps/xlsx";
import {
  activeTeamKey,
  agentOpen,
  holdLayout,
  navOnContext,
  skipForemanLanding,
  writeLayout,
} from "./fixtures/app-layout";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, serveFiles } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await navOnContext(page);
});

/**
 * A file in a context opens in the app for its type, from the Context tab and from an agent's
 * tile_open alike: Markdown in the reader, HTML as its page, Excel as a grid, Word as its page,
 * Excalidraw on its canvas, PDF in its viewer and an image as a picture.
 */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const TEXT = {
  "notes.md": "# Notes\n\nThe plan for the week.\n",
  "sketch.excalidraw": JSON.stringify({
    type: "excalidraw",
    version: 2,
    elements: [],
    appState: {},
  }),
};
const BYTES: Record<string, { body: Buffer | string; type: string }> = {
  "board.html": { body: "<h1>Board page</h1>", type: "text/html; charset=utf-8" },
  "budget.xlsx": { body: budgetXlsx(), type: "application/octet-stream" },
  "plan.docx": { body: plainDocx(), type: "application/octet-stream" },
  "deck.pdf": { body: pdfWithPhoto(2), type: "application/pdf" },
  "shot.png": { body: PNG, type: "image/png" },
};
const NAMES = [...Object.keys(TEXT), ...Object.keys(BYTES)];

/** How each type shows once open, in whichever tile shows it: a workspace's preview or its own. */
const shown = (page: Page, selector: string) =>
  page.locator(`[data-tile-body][data-tile-shown="true"] ${selector}`).first();
const VIEWERS: Record<string, (page: Page) => Locator> = {
  "notes.md": (page) => page.getByText("The plan for the week."),
  "sketch.excalidraw": (page) => shown(page, ".excalidraw"),
  "board.html": (page) =>
    page.frameLocator('iframe[src*="board.html"]').getByRole("heading", { name: "Board page" }),
  "budget.xlsx": (page) => shown(page, '[data-testid="sheet-viewer"]'),
  "plan.docx": (page) => shown(page, '[data-testid="doc-page"]'),
  "deck.pdf": (page) => shown(page, '[data-testid="pdf-viewer"]'),
  "shot.png": (page) => shown(page, 'img[src*="shot.png"]'),
};

/** The nav lists every file at the team's content root, and the frame host serves their bytes. */
async function serveContext(page: Page) {
  await page.addInitScript(
    ([root, names]) => {
      type Internals = {
        invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
      };
      let installed: Internals;
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        get: () => installed,
        set: (internals: Internals) => {
          installed = internals;
          const original = internals.invoke.bind(internals);
          internals.invoke = (command, args = {}) => {
            if (command !== "scan_pipeline_tree" || args.teamContentPath !== root)
              return original(command, args);
            return Promise.resolve({
              dirPath: "",
              dirName: "",
              absoluteDirPath: root,
              stories: [],
              docs: names.map((fileName) => ({ fileName, filePath: `${root}/${fileName}` })),
              subEpics: [],
              orderError: null,
              mainDoc: null,
            });
          };
        },
      });
    },
    [CONTENT_ROOT, NAMES] as const,
  );
  await page.route(
    (url) => url.hostname.startsWith("f-") && url.pathname.startsWith("/viewer/"),
    async (route: Route) => {
      const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!);
      const file = BYTES[name];
      const cors = { "access-control-allow-origin": "*", "access-control-expose-headers": "*" };
      if (!file) return route.fulfill({ status: 404, headers: cors, body: "not found" });
      await route.fulfill({ status: 200, headers: cors, contentType: file.type, body: file.body });
    },
  );
}

async function openApp(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await serveContext(page);
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, TEXT);
}

test("every file type in a context opens in its own viewer from the Context tab @p0", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await openApp(page);
  await page.evaluate(() => window.__stores!.useViewerStore.getState().setTerminalVisible(true));
  const id = await page.evaluate(async () => {
    const { newNamedWorkspace } = await import(
      /* @vite-ignore */ "/src/features/viewer/lib/named-workspaces-app.ts"
    );
    return (await newNamedWorkspace("codesense/docs:getting-started", { name: "Demo" })) as string;
  });
  expect(id).toBeTruthy();
  for (const name of NAMES) {
    await page
      .locator(`[data-filepath="${docPath(name)}"]`)
      .getByRole("button")
      .first()
      .click();
    await expect(VIEWERS[name](page), name).toBeVisible({ timeout: 30_000 });
  }
});

test("every file type in a context opens in its own viewer from an agent's tile_open @p0", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await openApp(page);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, leaf(docKey("notes.md")));
  for (const name of NAMES.filter((n) => n !== "notes.md")) {
    const key = docKey(name);
    expect(
      await agentOpen(page, TEAM_KEY, { ref: key, caller: null, agent: "dev" }),
      name,
    ).toBeTruthy();
    await page.locator(`[data-tile-tab="${key}"] [role="tab"]`).click();
    await expect(VIEWERS[name](page), name).toBeVisible({ timeout: 30_000 });
  }
});
