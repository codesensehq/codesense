// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, navOnContext, skipForemanLanding } from "./fixtures/app-layout";
import { CONTENT_ROOT, TEAM_KEY, docKey, docPath, longMarkdown } from "./fixtures/file-tiles";

/**
 * Agents, Settings and a machine's settings open in the file area, beside any nav files, through
 * the routes that open them today. Each keeps its view, opens once (a second open shows its tab
 * again), and wears its icon on the tab.
 */

const FILES = { "guide.md": longMarkdown("Guide", "lanterns", 10) };
const GUIDE = docKey("guide.md");
const URL = "/?tiles=on&persist=session";
const ROUTES = {
  agents: "/src/features/agents/agents-virtual-tab.ts",
  settings: "/src/features/settings/lib/open-settings-tab.ts",
  machines: "/src/features/shell/machines-virtual-tab.ts",
};

/** Main's slot on and the nav listing `FILES` at the team's content root. */
async function installWorld(page: Page) {
  await skipForemanLanding(page);
  await navOnContext(page);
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

const area = (page: Page) => page.getByTestId("file-area");
const fileArea = (page: Page) =>
  page.evaluate(() => {
    const { tabs, active } = window.__stores!.useViewerStore.getState().fileArea;
    return { tabs: [...tabs], active };
  });

/** Runs the route that opens a surface today. */
const route = (page: Page, which: keyof typeof ROUTES) =>
  page.evaluate(
    async ([module, which]) => {
      const m = await import(/* @vite-ignore */ module);
      if (which === "agents") m.openAgents();
      else if (which === "settings") m.openSettingsTab("appearance");
      else m.openMachines();
    },
    [ROUTES[which], which] as const,
  );

test("Agents, Settings and machine settings open as file-area tabs beside a nav file, once each, with their icons @p0", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await installWorld(page);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(URL);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  const nav = page.locator(`[data-filepath="${docPath("guide.md")}"]`);
  await expect(nav).toBeVisible({ timeout: 30_000 });
  await nav.getByRole("button", { name: "guide", exact: true }).click();
  await expect.poll(() => fileArea(page)).toEqual({ tabs: [GUIDE], active: GUIDE });

  await route(page, "agents");
  await expect
    .poll(() => fileArea(page))
    .toEqual({
      tabs: [GUIDE, "page:agents"],
      active: "page:agents",
    });
  await route(page, "settings");
  await expect
    .poll(() => fileArea(page))
    .toEqual({
      tabs: [GUIDE, "page:agents", "page:settings"],
      active: "page:settings",
    });
  await route(page, "machines");
  await expect
    .poll(() => fileArea(page))
    .toEqual({
      tabs: [GUIDE, "page:agents", "page:settings", "page:machines"],
      active: "page:machines",
    });

  // Each keeps its view, in the area, and wears its icon on the tab.
  for (const [name, title] of [
    ["agents", "Agents"],
    ["settings", "Settings"],
    ["machines", "Machines"],
  ] as const) {
    // The area's own tab, in the top row over it, by its title: a view's inner tabs may share
    // its name.
    const t = page
      .getByTestId("file-area-tabs")
      .getByRole("tab", { name: title, exact: true })
      .and(page.locator(`[title="${title}"]`));
    await t.click();
    await expect(area(page).locator(`[data-tile-body="page:${name}"]`).first()).toBeVisible();
    await expect(t.locator("svg").first()).toBeVisible();
  }

  // Opening one already open shows its tab, never a second copy.
  await route(page, "settings");
  await expect.poll(() => fileArea(page)).toMatchObject({ active: "page:settings" });
  expect((await fileArea(page)).tabs).toEqual([
    GUIDE,
    "page:agents",
    "page:settings",
    "page:machines",
  ]);

  // None is a tile of main's workspace.
  const held = await page.evaluate(() =>
    JSON.stringify(window.__stores!.useViewerStore.getState().workspaceTileLayout),
  );
  expect(held).not.toContain("page:settings");
});
