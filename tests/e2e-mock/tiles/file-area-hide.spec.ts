// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { runShortcut } from "./fixtures/run-shortcut";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * Hiding the file area (frame I4) and F6 through it. The hide button in the file tabs' cell (or
 * ⌥⌘B) hides the area and keeps its tabs; a "‹n› tabs" button at the row's end shows it again, as
 * ⌥⌘B and a nav click do; a cell too narrow for ⋯, hide, +N and the active pill moves the hide
 * button into ⋯; F6 and ⇧F6 walk nav → main → file area, skipping the area while it is hidden,
 * and the focused column carries one 2px rule in the top row.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "notes.md": longMarkdown("Notes", "harbours", 10),
};
const GUIDE = docKey("guide.md");
const NOTES = docKey("notes.md");
const APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const URL = "/?tiles=on&persist=session";

/** Main's slot on, the nav listing `FILES` at the team's content root, each served from the page. */
async function installWorld(page: Page) {
  await skipForemanLanding(page);
  await page.addInitScript(
    ([root, files]) => {
      localStorage.setItem("mock.tilesBottomSlot", "on");
      localStorage.setItem("mock.tilesMainWorkspace", "on");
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
            if (command === "scan_pipeline_tree" && args.teamContentPath === root)
              return Promise.resolve({
                dirPath: "",
                dirName: "",
                absoluteDirPath: root,
                stories: [],
                docs: Object.keys(files).map((fileName) => ({
                  fileName,
                  filePath: `${root}/${fileName}`,
                })),
                subEpics: [],
                orderError: null,
                mainDoc: null,
              });
            const path = args.path;
            if (command === "read_file" && typeof path === "string") {
              const name = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
              if (name !== null && name in files) return Promise.resolve(files[name]);
            }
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
}

const newWorkspace = (page: Page, name: string) =>
  page.evaluate(
    async ([app, teamKey, name]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      return (await newNamedWorkspace(teamKey, { name })) as string | null;
    },
    [APP, TEAM_KEY, name] as const,
  );

const navRow = (page: Page, name: string) =>
  page
    .locator(`[data-filepath="${docPath(`${name}.md`)}"]`)
    .getByRole("button", { name, exact: true });
/** The area's tabs, in the title bar's cell over it. */
const areaTabs = (page: Page) =>
  page.getByTestId("title-bar").getByRole("tablist", { name: "Open files" });

const hideButton = (page: Page) => page.getByRole("button", { name: "Hide file area" });
const showButton = (page: Page) => page.getByTestId("file-area-show");
const fileAreaState = (page: Page) =>
  page.evaluate(() => {
    const { tabs, hidden } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], hidden };
  });
const f6 = (page: Page, back = false) =>
  runShortcut(page, back ? "viewer.focus-landmark-prev" : "viewer.focus-landmark-next");
/** The top row's cells carrying the focus rule. */
const ruled = (page: Page) =>
  page
    .locator("[data-testid='title-bar'] [data-column-focused]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));

async function openAreaWithTwoFiles(page: Page) {
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await navRow(page, "notes").click();
  await expect.poll(() => fileAreaState(page)).toEqual({ tabs: [GUIDE, NOTES], hidden: false });
}

test.beforeEach(({ page }) => installWorld(page));

test('the hide button hides the area keeping its tabs; the "‹n› tabs" button, ⌥⌘B and a nav click show it again @p0', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  await expect(showButton(page)).toHaveCount(0);

  await hideButton(page).click();
  await expect(page.getByTestId("file-area")).toHaveCount(0);
  await expect.poll(() => fileAreaState(page)).toEqual({ tabs: [GUIDE, NOTES], hidden: true });
  await expect(showButton(page)).toHaveText("2 tabs");

  // Its tooltip names the key and lists the hidden tabs.
  await showButton(page).hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText(/Show file area/);
  await expect(tip).toContainText("guide");
  await expect(tip).toContainText("notes");

  await showButton(page).click();
  await expect(page.getByTestId("file-area")).toBeVisible();
  await expect(showButton(page)).toHaveCount(0);

  await runShortcut(page, "viewer.toggle-file-area");
  await expect(page.getByTestId("file-area")).toHaveCount(0);
  await runShortcut(page, "viewer.toggle-file-area");
  await expect(page.getByTestId("file-area")).toBeVisible();

  await runShortcut(page, "viewer.toggle-file-area");
  await expect(showButton(page)).toBeVisible();
  await navRow(page, "guide").click();
  await expect(page.getByTestId("file-area")).toBeVisible();
  await expect.poll(() => fileAreaState(page)).toEqual({ tabs: [GUIDE, NOTES], hidden: false });
});

test("with no workspace open there is no hide button and ⌥⌘B does nothing @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await expect(page.getByTestId("file-area")).toBeVisible();
  await expect(hideButton(page)).toHaveCount(0);
  await runShortcut(page, "viewer.toggle-file-area");
  await expect(page.getByTestId("file-area")).toBeVisible();
  expect((await fileAreaState(page)).hidden).toBe(false);
});

test("a file cell too narrow for ⋯, hide, +N and the active pill takes hide into its ⋯ menu; the hidden area's button never folds @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  await expect(hideButton(page)).toBeVisible();
  await page.evaluate(() => {
    const { fileArea } = window.__stores!.useViewerStore.getState();
    window.__stores!.useViewerStore.setState({ fileArea: { ...fileArea, split: 0.9 } });
  });
  await expect(hideButton(page)).toHaveCount(0);
  // The area is on the left, so its narrow cell's ⋯ is covered by main's cell: open it by keys.
  await areaTabs(page)
    .locator("xpath=ancestor::*[@data-testid='tile-tab-bar']")
    .getByRole("button", { name: /^More for/ })
    .focus();
  await page.keyboard.press("Enter");
  const row = page.getByRole("menuitem", { name: /^Hide file area/ });
  await expect(row).toBeVisible();
  await row.click();
  await expect(showButton(page)).toBeVisible();
  await expect(showButton(page)).toHaveText("2 tabs");
});

test("F6 and ⇧F6 walk nav → main → file area, skip the area while hidden, and one 2px rule follows focus @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openAreaWithTwoFiles(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  const stops: (string | null)[] = [];
  for (let i = 0; i < 8; i++) {
    await f6(page);
    stops.push(
      await page.evaluate(() =>
        document.activeElement?.closest("[data-column-bar]") ? "file-area-tab" : null,
      ),
    );
    if (stops.at(-1) === "file-area-tab") break;
  }
  expect(stops.at(-1)).toBe("file-area-tab");
  // Landing on the shown tab, with the rule under the file cell alone, 2px thick.
  await expect(page.locator("[role=tab][aria-selected=true]:focus")).toContainText("notes");
  await expect.poll(() => ruled(page)).toEqual(["title-bar-file-tabs"]);
  const rule = await page
    .getByTestId("title-bar-file-tabs")
    .evaluate((el) => getComputedStyle(el, "::after").height);
  expect(rule).toBe("2px");

  // The next stop is past the area, and the rule left it.
  await f6(page);
  await expect.poll(() => ruled(page)).not.toContain("title-bar-file-tabs");
  await f6(page, true);
  await expect.poll(() => ruled(page)).toEqual(["title-bar-file-tabs"]);

  // Hidden, the area is skipped both ways.
  await runShortcut(page, "viewer.toggle-file-area");
  await expect(showButton(page)).toBeVisible();
  for (let i = 0; i < 10; i++) {
    await f6(page);
    expect(await page.evaluate(() => !!document.activeElement?.closest("[data-column-bar]"))).toBe(
      false,
    );
  }
});

test("a file tile's tab dragged onto the hidden area's \"‹n› tabs\" button shows the area with the file as its active tab @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openApp(page);
  expect(await newWorkspace(page, "Sprint")).toBe("ws:sprint");
  await expect(page.locator(`[data-filepath="${docPath("guide.md")}"]`)).toBeVisible({
    timeout: 30_000,
  });
  await navRow(page, "guide").click();
  await expect.poll(() => fileAreaState(page)).toEqual({ tabs: [GUIDE], hidden: false });
  await hideButton(page).click();
  await expect(showButton(page)).toHaveText("1 tab");

  // notes opens as a tile of its own, right of the focused one.
  await page.evaluate(
    async ([app, team, key]) => {
      const { openToTheSide } = await import(/* @vite-ignore */ app);
      openToTheSide(team, key);
    },
    ["/src/features/viewer/lib/tile-menu-moves.ts", TEAM_KEY, NOTES] as const,
  );
  // Split it off to the right edge of the workspace, so the file is a tile of its own.
  const first = (await page.getByRole("tab", { name: /^notes/ }).boundingBox())!;
  const body = (await page
    .locator("[data-tile-body][data-tile-shown='true']")
    .first()
    .boundingBox())!;
  await page.mouse.move(first.x + 20, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + 20, first.y + 80, { steps: 6 });
  await page.mouse.move(body.x + body.width - 20, body.y + body.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByRole("tab", { name: /^Terminal/ })).toBeVisible();
  const pill = page.getByRole("tab", { name: /^notes/ });
  await expect(pill).toBeVisible();
  const from = (await pill.boundingBox())!;
  const to = (await showButton(page).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 60, { steps: 6 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await expect(page.getByTestId("status-line")).toContainText("to the file area");
  await page.mouse.up();

  await expect(page.getByTestId("file-area")).toBeVisible();
  await expect(showButton(page)).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { tabs, active, hidden } = window.__stores!.useViewerStore.getState().fileArea;
        return { tabs: [...tabs], active, hidden };
      }),
    )
    .toEqual({ tabs: [GUIDE, NOTES], active: NOTES, hidden: false });
  await expect(areaTabs(page).getByRole("tab", { name: /^notes/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
