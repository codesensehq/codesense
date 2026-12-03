// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * The file list while a team's content is read: the mock answers `scan_pipeline_tree` from the
 * test, which pushes each partial down the scan's channel and settles it when it chooses. The
 * page's clock is the test's, so the status line's timers move only when the test moves them.
 */

type Doc = { fileName: string; filePath: string; pending?: boolean };
type Tree = {
  dirPath: string;
  dirName: string;
  absoluteDirPath: string;
  stories: never[];
  docs: Doc[];
  subEpics: Tree[];
  orderError: null;
  mainDoc: null;
  pending?: boolean;
  progress?: { filesSeen: number; filesPending: number; dirsPending: number; stopped: boolean };
};
type ScanControl = {
  calls: { root: string }[];
  send: (tree: Tree) => void;
  resolve: (tree: Tree) => void;
  reject: (error: string) => void;
};
declare global {
  interface Window {
    __scan?: ScanControl;
  }
}

async function holdScans(page: Page) {
  await page.addInitScript(() => {
    type Internals = {
      invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
      runCallback: (id: number, payload: unknown) => void;
    };
    type Held = {
      root: string;
      channel: number;
      index: number;
      resolve: (tree: unknown) => void;
      reject: (error: string) => void;
    };
    const held: Held[] = [];
    let internalsRef: Internals;
    const latest = () => held[held.length - 1];
    window.__scan = {
      calls: [],
      send: (tree) => {
        const scan = latest();
        internalsRef.runCallback(scan.channel, { index: scan.index++, message: tree });
      },
      resolve: (tree) => latest().resolve(tree),
      reject: (error) => latest().reject(error),
    };
    let installed: Internals;
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => installed,
      set: (internals: Internals) => {
        installed = internals;
        internalsRef = internals;
        const original = internals.invoke.bind(internals);
        internals.invoke = (command, args = {}) => {
          const root = String(args.teamContentPath ?? "");
          // Only the team under test reads on the test's word; any other team reads as usual.
          if (command !== "scan_pipeline_tree" || !root.includes("/acme/widgets/default"))
            return original(command, args);
          const channel = (args.partial as { id: number } | undefined)?.id ?? -1;
          window.__scan!.calls.push({ root });
          return new Promise((resolve, reject) =>
            held.push({ root, channel, index: 0, resolve, reject }),
          );
        };
      },
    });
  });
}

async function openTeam(page: Page): Promise<string> {
  await holdScans(page);
  await page.goto("/?scenario=noSourceRepos");
  await page.waitForFunction(() =>
    window.__stores?.useOrgStore.getState().orgs.some((o) => o.slug === "acme/widgets"),
  );
  // Boot lands on the docs team first; switching before it does is undone.
  await expect(page.getByRole("navigation", { name: "Team" })).toBeVisible({ timeout: 30_000 });
  // Installed after boot: only the timers the read starts are the test's.
  await page.clock.install();
  await page.evaluate(() => {
    const { useOrgStore: org, useViewerStore: viewer } = window.__stores!;
    org.setState({ orgs: [...org.getState().orgs] });
    org.getState().setActiveOrg("acme/widgets");
    org.getState().setActiveTeam("default");
    viewer.getState().setLayoutMode("viewer");
    viewer.getState().closeAllTabs("acme/widgets:default");
    viewer.setState({ workspaceTraySeenCoachmark: true });
  });
  // The switch to the team waits on the page's timers, which only the test moves now.
  await expect
    .poll(async () => {
      await page.clock.runFor(50);
      return scanCount(page);
    })
    .toBeGreaterThan(0);
  return page.evaluate(() => window.__scan!.calls.at(-1)!.root);
}

const scanCount = (page: Page) => page.evaluate(() => window.__scan!.calls.length);
const send = (page: Page, tree: Tree) => page.evaluate((t) => window.__scan!.send(t), tree);
const resolve = (page: Page, tree: Tree) => page.evaluate((t) => window.__scan!.resolve(t), tree);
const reject = (page: Page, error: string) => page.evaluate((e) => window.__scan!.reject(e), error);
/** Let the page settle a moment on the test's clock. */
const tick = (page: Page, ms = 250) => page.clock.runFor(ms);

const name = (n: number) => `plan-${String(n).padStart(3, "0")}`;
function folder(root: string, dirPath: string, docs: Doc[], extra: Partial<Tree> = {}): Tree {
  return {
    dirPath,
    dirName: dirPath.split("/").pop() ?? "",
    absoluteDirPath: dirPath ? `${root}/${dirPath}` : root,
    stories: [],
    docs,
    subEpics: [],
    orderError: null,
    mainDoc: null,
    ...extra,
  };
}
/** `count` files at the root, the last `pending` of them not read yet. */
function plans(root: string, count: number, pending: number, stopped = false): Tree {
  const docs = Array.from({ length: count }, (_, i) => ({
    fileName: `${name(i + 1)}.md`,
    filePath: `${root}/${name(i + 1)}.md`,
    ...(i >= count - pending ? { pending: true } : {}),
  }));
  return folder(root, "", docs, {
    progress: { filesSeen: count, filesPending: pending, dirsPending: 0, stopped },
  });
}
const complete = (root: string, count: number): Tree => {
  const { progress: _, ...tree } = plans(root, count, 0);
  return { ...tree, docs: tree.docs.map(({ pending: __, ...doc }) => doc) };
};

// The docs team's nav stays mounted, hidden, beside the team's under test.
const nav = (page: Page) => page.getByRole("navigation", { name: "Team" });
const statusLine = (page: Page) => nav(page).getByTestId("nav-read-status");
const row = (page: Page, label: string) =>
  page.getByRole("list").getByRole("button", { name: label, exact: true });

async function noFalseNone(page: Page) {
  await expect(page.getByText(/Nothing matches/)).toHaveCount(0);
  await expect(page.getByText("Nothing here yet")).toHaveCount(0);
  expect(await page.getByRole("alert").count()).toBeLessThanOrEqual(1);
}

test("a read fills in, stops, continues and clears its line @p0", async ({ page }) => {
  const root = await openTeam(page);

  await tick(page, 300);
  await expect(statusLine(page)).toContainText("Reading team context…");
  await noFalseNone(page);

  await send(page, plans(root, 60, 20));
  await tick(page);
  await expect(statusLine(page)).toContainText("Filling in details");
  await expect(statusLine(page)).toContainText("40 / 60");
  await expect(page.getByRole("list")).toHaveAttribute("aria-busy", "true");

  // The selected row and the scroll offset hold across partials.
  await row(page, name(5)).click();
  await tick(page);
  const scroller = page.getByRole("list");
  await scroller.evaluate((el) => el.scrollTo({ top: 240 }));
  await tick(page);
  const offset = await scroller.evaluate((el) => el.scrollTop);
  expect(offset).toBeGreaterThan(0);
  await send(page, plans(root, 60, 10));
  await tick(page);
  await expect(statusLine(page)).toContainText("50 / 60");
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(offset);
  await scroller.evaluate((el) => el.scrollTo({ top: 0 }));
  await tick(page);
  await expect(page.locator(".cs-sidebar-item-selected")).toContainText(name(5));

  // A typed filter survives a partial, and a miss mid-read is no "none".
  const filter = nav(page).getByTestId("left-nav-search-input");
  await filter.fill("plan-05");
  await tick(page);
  await expect(page.getByText("More matches may appear")).toBeVisible();
  await send(page, plans(root, 60, 8));
  await tick(page);
  await expect(filter).toHaveValue("plan-05");
  await expect(row(page, name(51))).toBeVisible();
  await noFalseNone(page);
  await filter.fill("zzz");
  await tick(page);
  await expect(page.getByText("More matches may appear")).toBeVisible();
  await noFalseNone(page);
  await filter.fill("");
  await tick(page);

  await tick(page, 10_000);
  await expect(statusLine(page)).toContainText("Still filling in");

  await resolve(page, plans(root, 60, 5, true));
  await tick(page);
  await expect(statusLine(page)).toContainText("Stopped at 55 of 60 files");
  await expect(page.getByRole("list")).not.toHaveAttribute("aria-busy", "true");
  await noFalseNone(page);

  await page.getByRole("button", { name: "Continue reading", exact: true }).click();
  await expect(statusLine(page)).toContainText("Filling in details");
  await expect.poll(() => scanCount(page)).toBe(2);
  await send(page, plans(root, 60, 2));
  await tick(page);
  await expect(statusLine(page)).toContainText("58 / 60");
  await resolve(page, complete(root, 60));
  await tick(page);
  await expect(statusLine(page)).toHaveCount(0);
  await expect(page.getByRole("list")).not.toHaveAttribute("aria-busy", "true");
  await expect(row(page, name(1))).toBeVisible();
});

test("a read that fails partway keeps its rows and marks the folder @p0", async ({ page }) => {
  const root = await openTeam(page);
  const later = folder(root, "later", [], { pending: true });
  await send(page, { ...plans(root, 4, 0), subEpics: [later] });
  await tick(page);
  await expect(row(page, name(1))).toBeVisible();

  await reject(page, `Failed to read directory: ${root}/later: Permission denied (os error 13)`);
  await tick(page);
  const alert = page.getByRole("alert");
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("Couldn't read later");
  await expect(alert).toContainText("Permission denied. Everything else is shown.");
  await expect(row(page, name(1))).toBeVisible();
  await expect(page.getByTestId("nav-folder-read-failed")).toContainText("Couldn't read");
  await noFalseNone(page);

  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => scanCount(page)).toBe(2);
  await resolve(page, { ...complete(root, 4), subEpics: [folder(root, "later", [])] });
  await tick(page);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("nav-folder-read-failed")).toHaveCount(0);
});

test("a read that fails with nothing read shows the block with Copy details @p0", async ({
  page,
}) => {
  const root = await openTeam(page);
  await reject(page, `Failed to read directory: ${root}: No such file or directory (os error 2)`);
  await tick(page);
  const alert = page.getByRole("alert");
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("Couldn't read team context");
  await expect(alert).toContainText("isn't there");
  await expect(alert.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(alert.getByRole("button", { name: "Copy details", exact: true })).toBeVisible();
  await expect(alert).toContainText("Retry looks for the folder again.");
  await expect(page.getByRole("button", { name: "New file", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Nothing matches/)).toHaveCount(0);
});

test("a complete read with no files says the team has none yet @p0", async ({ page }) => {
  const root = await openTeam(page);
  await resolve(page, folder(root, "", []));
  await tick(page);
  const empty = nav(page).getByTestId("left-nav-empty");
  await expect(empty).toContainText("No files in default yet");
  await expect(empty.getByRole("button", { name: "New file", exact: true })).toBeVisible();
  await expect(statusLine(page)).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
