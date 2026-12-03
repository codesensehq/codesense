// @vitest-environment node
// SPDX-License-Identifier: MIT
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  launchFirst,
  tileSpecModules,
  warmMockServer,
  type WarmBrowser,
} from "./playwright-guard-mock";

type FakePage = {
  goto?: () => Promise<unknown>;
  waitForFunction?: () => Promise<unknown>;
  evaluate?: () => Promise<string[]>;
  /** Runs each time a pass settles, with the callback the warm-up registered for navigations. */
  onSettle?: (navigated: () => void) => void;
};

/** A browser whose one page does what `page` says; each step resolves unless overridden. */
function fakeBrowser(page: FakePage = {}) {
  const close = vi.fn(async () => {});
  const browser = {
    newPage: async () => {
      let navigated = () => {};
      return {
        goto: page.goto ?? (async () => null),
        waitForFunction: page.waitForFunction ?? (async () => null),
        evaluate: page.evaluate ?? (async () => []),
        mainFrame: () => "main",
        on: (_event: string, listener: (frame: string) => void) => {
          navigated = () => listener("main");
        },
        waitForTimeout: async () => page.onSettle?.(navigated),
      };
    },
    close,
    browserType: () => ({ name: () => "chromium" }),
  } as unknown as WarmBrowser;
  return { browser, close };
}

/** Runs the warm-up with `launch`, and returns the lines it logged. */
async function warm(launch: () => Promise<WarmBrowser>, deadlineMs = 1_000) {
  const lines: string[] = [];
  await warmMockServer("http://localhost:1", {
    launch,
    deadlineMs,
    settleMs: 0,
    modules: () => ["/src/a.ts", "/src/b.ts"],
    log: (line) => lines.push(line),
  });
  return lines;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it("skips with one line, launching nothing, when BASE_URL names the server", async () => {
  vi.stubEnv("BASE_URL", "http://localhost:4173");
  const launch = vi.fn(async () => fakeBrowser().browser);
  expect(await warm(launch)).toEqual(["skipped: BASE_URL names a server this run did not start"]);
  expect(launch).not.toHaveBeenCalled();
});

it("skips with one line naming each engine's launch error when none launches", async () => {
  vi.stubEnv("BASE_URL", "");
  const engine = (name: string, error?: string) => ({
    name: () => name,
    launch: async () => {
      if (error) throw new Error(error);
      return fakeBrowser().browser;
    },
  });
  const notInstalled = "browserType.launch: Executable doesn't exist at /ms-playwright/x\n╔═══";
  const crashed = "browserType.launch: Target page, context or browser has been closed\nlog: …";
  expect(
    await warm(() => launchFirst([engine("chromium", notInstalled), engine("webkit", crashed)])),
  ).toEqual([
    "skipped: no engine launches here (chromium: browserType.launch: Executable doesn't exist " +
      "at /ms-playwright/x; webkit: browserType.launch: Target page, context or browser has been closed)",
  ]);
  // The first engine that launches is used.
  const [line] = await warm(() =>
    launchFirst([engine("chromium", notInstalled), engine("webkit")]),
  );
  expect(line).toMatch(/^chromium loaded the tile world/);
});

it("logs the modules it loaded, naming any that failed, and closes the browser", async () => {
  vi.stubEnv("BASE_URL", "");
  const { browser, close } = fakeBrowser({ evaluate: async () => ["/src/b.ts"] });
  const [line] = await warm(async () => browser);
  expect(line).toMatch(
    /^chromium loaded the tile world and 1 of 2 modules in \d+ ms; failed: \/src\/b\.ts$/,
  );
  expect(close).toHaveBeenCalled();
});

it("runs again when the dev server reloads the page, and stops at a pass that stays put", async () => {
  vi.stubEnv("BASE_URL", "");
  const evaluate = vi
    .fn<() => Promise<string[]>>()
    // Pass 1: a reload tears the imports down; pass 2: one lands after them; pass 3: quiet.
    .mockRejectedValueOnce(
      new Error("page.evaluate: Execution context was destroyed, most likely\n…"),
    )
    .mockResolvedValue([]);
  let settles = 0;
  const { browser } = fakeBrowser({
    evaluate,
    onSettle: (navigated) => {
      if (++settles === 2) navigated();
    },
  });
  const [line] = await warm(async () => browser);
  expect(evaluate).toHaveBeenCalledTimes(3);
  expect(line).toMatch(
    /^chromium loaded the tile world and 2 of 2 modules in \d+ ms; ran 3 passes, the dev server reloaded the page between them$/,
  );
});

it("gives up after four passes when the page keeps reloading, and says so", async () => {
  vi.stubEnv("BASE_URL", "");
  const evaluate = vi.fn<() => Promise<string[]>>(async () => []);
  const { browser, close } = fakeBrowser({ evaluate, onSettle: (navigated) => navigated() });
  const [line] = await warm(async () => browser);
  expect(evaluate).toHaveBeenCalledTimes(4);
  expect(line).toMatch(/; ran 4 passes, .*; still reloading after the last pass$/);
  expect(close).toHaveBeenCalled();
});

it("does not swallow an evaluate error that is not a reload", async () => {
  vi.stubEnv("BASE_URL", "");
  const { browser } = fakeBrowser({ evaluate: () => Promise.reject(new Error("boom")) });
  expect(await warm(async () => browser)).toEqual([
    expect.stringMatching(/^gave up after \d+ ms, tests start cold: boom$/),
  ]);
});

it("resolves with one line when the server is unreachable", async () => {
  vi.stubEnv("BASE_URL", "");
  const { browser, close } = fakeBrowser({
    goto: () => Promise.reject(new Error("net::ERR_CONNECTION_REFUSED at http://localhost:1/\n…")),
  });
  const lines = await warm(async () => browser);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^gave up after \d+ ms, tests start cold: net::ERR_CONNECTION_REFUSED/);
  expect(close).toHaveBeenCalled();
});

it("resolves at its deadline when a step never settles, closing the browser", async () => {
  vi.stubEnv("BASE_URL", "");
  const { browser, close } = fakeBrowser({ evaluate: () => new Promise(() => {}) });
  expect(await warm(async () => browser, 50)).toEqual([
    "gave up at its 50 ms deadline, tests start cold",
  ]);
  expect(close).toHaveBeenCalled();
});

it("closes a browser whose launch lands after the deadline", async () => {
  vi.stubEnv("BASE_URL", "");
  const { browser, close } = fakeBrowser();
  let land!: (b: WarmBrowser) => void;
  const lines = await warm(() => new Promise((resolve) => (land = resolve)), 20);
  expect(lines).toEqual(["gave up at its 20 ms deadline, tests start cold"]);
  land(browser);
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
});

it("finds the /src modules quoted in the specs and their fixtures, and no others", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tile-modules-"));
  try {
    fs.mkdirSync(path.join(dir, "fixtures/nested"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "a.spec.ts"),
      `const A = "/src/a/store.ts";\nconst B = '/src/b/view.tsx';\nconst C = \`/src/c/skip.ts\`;\n`,
    );
    fs.writeFileSync(
      path.join(dir, "fixtures/nested/host.ts"),
      `import("/src/a/store.ts");\nconst D = "/src/d.ts";\n`,
    );
    fs.writeFileSync(path.join(dir, "notes.md"), `"/src/e.ts"\n`);
    expect(tileSpecModules(dir)).toEqual(["/src/a/store.ts", "/src/b/view.tsx", "/src/d.ts"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("finds the modules the tile specs evaluate today", () => {
  const modules = tileSpecModules();
  expect(modules).toContain("/src/shared/terminal/terminal-manager.ts");
  expect(modules).toContain("/src/shared/stores/viewer-store.ts");
  for (const m of modules) expect(fs.existsSync(path.join(process.cwd(), m))).toBe(true);
});
