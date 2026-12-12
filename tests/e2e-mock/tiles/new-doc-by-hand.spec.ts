// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { CONTENT_ROOT, TEAM_KEY, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * New docs by hand: the Context header's + creates a file at once under a free name and names it
 * in its tree row, with the doc open in the file area, editing. The content lives in the page
 * (`window.__files`), as the mock backend serves no team content: create, move, list, read and
 * write all answer from it, and a scan lists what is in it.
 */

const FILES = { "guide.md": longMarkdown("Guide", "lanterns", 4) };
const URL = "/?tiles=on&persist=session";

async function installWorld(page: Page) {
  await skipForemanLanding(page);
  await navOnContext(page);
  await page.addInitScript(
    ([root, files]) => {
      localStorage.setItem("mock.tilesBottomSlot", "on");
      localStorage.setItem("mock.tilesMainWorkspace", "on");
      const store: Record<string, string> = {};
      for (const [name, text] of Object.entries(files)) store[`${root}/${name}`] = text;
      (window as unknown as { __files: Record<string, string> }).__files = store;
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
            const path = typeof args.path === "string" ? args.path : "";
            if (command === "create_file") {
              if (path in store) return Promise.reject(new Error(`File already exists: ${path}`));
              store[path] = String(args.content ?? "");
              return Promise.resolve();
            }
            if (command === "write_content_file") {
              store[path] = String(args.content ?? "");
              return Promise.resolve();
            }
            if (command === "move_content_file") {
              const from = String(args.fromPath);
              const to = String(args.toPath);
              if (to in store) return Promise.reject(new Error(`target already exists: ${to}`));
              store[to] = store[from] ?? "";
              delete store[from];
              return Promise.resolve();
            }
            if (command === "read_file" && path in store) return Promise.resolve(store[path]);
            if (command === "list_directory" && args.dirPath === root)
              return Promise.resolve(
                Object.keys(store)
                  .filter(
                    (p) => p.startsWith(`${root}/`) && !p.slice(root.length + 1).includes("/"),
                  )
                  .map((p) => ({
                    name: p.slice(root.length + 1),
                    path: p,
                    is_dir: false,
                    extension: null,
                    size: 0,
                  })),
              );
            if (command === "scan_pipeline_tree" && args.teamContentPath === root)
              return Promise.resolve({
                dirPath: "",
                dirName: "",
                absoluteDirPath: root,
                stories: [],
                docs: Object.keys(store)
                  .filter(
                    (p) => p.startsWith(`${root}/`) && !p.slice(root.length + 1).includes("/"),
                  )
                  .map((filePath) => ({ fileName: filePath.slice(root.length + 1), filePath })),
                subEpics: [],
                orderError: null,
                mainDoc: null,
              });
            return original(command, args);
          };
        },
      });
    },
    [CONTENT_ROOT, FILES] as const,
  );
}

async function openApp(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(URL);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  // The guide is open: a New lands in the focused file's folder, the team's root.
  const row = page.locator(`[data-filepath="${docPath("guide.md")}"]`);
  await row.getByRole("button", { name: "guide", exact: true }).click({ timeout: 30_000 });
  await expect(page.getByTestId("file-area")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("file-area").getByText("lanterns").first()).toBeVisible({
    timeout: 30_000,
  });
}

const files = (page: Page) =>
  page.evaluate(() => Object.keys((window as unknown as { __files: object }).__files).sort());
const area = (page: Page) => page.getByTestId("file-area");
const areaEditor = (page: Page) => area(page).locator(".cm-content");
const renameField = (page: Page) => page.getByTestId("nav-inline-rename").getByRole("textbox");

/** + › Markdown doc, from the Context header. */
async function newMarkdown(page: Page) {
  await page.getByTestId("nav-new-button").click();
  await expect(page.getByTestId("nav-new-menu")).toContainText("New in");
  await page.getByTestId("nav-new-markdown").click();
}

test.beforeEach(({ page }) => installWorld(page));

test("+ › Markdown doc makes Untitled.md at once, in edit mode; typing a name and Enter renames it and keeps you in the doc @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  await newMarkdown(page);

  // On disk already, named in its row with the base name selected, and open for writing.
  await expect.poll(() => files(page)).toContain(docPath("Untitled.md"));
  await expect(renameField(page)).toHaveValue("Untitled.md");
  await expect(areaEditor(page)).toBeVisible({ timeout: 30_000 });
  await expect(area(page).locator(".cm-placeholder")).toHaveText("Start writing…");

  await page.keyboard.type("idea");
  await page.keyboard.press("Enter");

  await expect.poll(() => files(page)).toContain(docPath("idea.md"));
  expect(await files(page)).not.toContain(docPath("Untitled.md"));
  await expect(page.getByTestId("nav-inline-rename")).toHaveCount(0);
  // The doc is still open for writing, with the caret in it.
  await expect(areaEditor(page)).toBeVisible({ timeout: 30_000 });
  await expect(areaEditor(page)).toBeFocused({ timeout: 10_000 });
  await expect(
    page
      .locator(`[data-filepath="${docPath("idea.md")}"]`)
      .getByRole("button", { name: "idea", exact: true }),
  ).toBeVisible();
});

test("a taken name shows the error under the field, which stays open; Esc keeps the starting name @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  await newMarkdown(page);
  await expect(renameField(page)).toHaveValue("Untitled.md");

  await page.keyboard.type("guide");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("A file named “guide.md” already exists here");
  await expect(renameField(page)).toBeVisible();
  // Never overwritten: the guide is as it was, and Untitled.md is still there.
  const all = await files(page);
  expect(all).toContain(docPath("Untitled.md"));
  expect(all).toContain(docPath("guide.md"));

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("nav-inline-rename")).toHaveCount(0);
  expect(await files(page)).toContain(docPath("Untitled.md"));
});

test("a name with a slash is refused, and a second New takes Untitled 2.md @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  await newMarkdown(page);
  await expect(renameField(page)).toHaveValue("Untitled.md");
  await page.keyboard.type("a/b");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Names can't contain / or :");
  await page.keyboard.press("Escape");

  await newMarkdown(page);
  await expect(renameField(page)).toHaveValue("Untitled 2.md");
  await expect.poll(() => files(page)).toContain(docPath("Untitled 2.md"));
});

test("the + menu filters as you type, and ⌥⌘N opens it @p0", async ({ page }) => {
  test.setTimeout(180_000);
  await openApp(page);
  const mac = await page.evaluate(() => navigator.platform.includes("Mac"));
  await page.keyboard.press(mac ? "Alt+Meta+n" : "Alt+Control+n");
  await expect(page.getByTestId("nav-new-menu")).toBeVisible();
  await page.keyboard.type("xls");
  await expect(page.getByTestId("nav-new-no-match")).toContainText("No type matches “xls”");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("nav-new-menu")).toHaveCount(0);
});

test("+ › Excalidraw drawing makes a blank scene named Untitled drawing.excalidraw @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openApp(page);
  await page.getByTestId("nav-new-button").click();
  await page.getByTestId("nav-new-excalidraw").click();
  const path = docPath("Untitled drawing.excalidraw");
  await expect.poll(() => files(page)).toContain(path);
  await expect(renameField(page)).toHaveValue("Untitled drawing.excalidraw");
  const scene = await page.evaluate(
    (p) => JSON.parse((window as unknown as { __files: Record<string, string> }).__files[p]),
    path,
  );
  expect(scene).toMatchObject({ type: "excalidraw", elements: [] });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("nav-inline-rename")).toHaveCount(0);
});
