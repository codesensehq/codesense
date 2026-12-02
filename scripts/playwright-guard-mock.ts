// SPDX-License-Identifier: MIT
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type { Browser } from "@playwright/test";
import { guardConfigServer } from "./playwright-worktree-guard";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TILES_DIR = path.join(REPO_ROOT, "tests/e2e-mock/tiles");
/** The tile specs' world: the agents team with tiles on and its team worker. */
const WORLD = "/?agents=team&tiles=on&worker=1";
/** The whole warm-up, launch to close. Past it the tests start cold rather than wait. */
const WARM_DEADLINE_MS = 90_000;

/** The parts of a browser the warm-up uses, so a test can pass a fake one. */
export type WarmBrowser = Pick<Browser, "newPage" | "close" | "browserType">;

export type WarmOptions = {
  /** Resolves to a launched browser; rejects, saying why, when no engine launches here. */
  launch?: () => Promise<WarmBrowser>;
  deadlineMs?: number;
  modules?: () => string[];
  log?: (line: string) => void;
};

const logLine = (line: string) => console.log(`[mock warm-up] ${line}`);

/** Every `"/src/….ts(x)"` literal in the tile specs and their fixtures: the modules they import in the page. */
export function tileSpecModules(dir = TILES_DIR): string[] {
  const found = new Set<string>();
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const file = path.join(d, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.tsx?$/.test(entry.name))
        for (const m of fs.readFileSync(file, "utf8").matchAll(/["'](\/src\/[\w./-]+\.tsx?)["']/g))
          found.add(m[1]);
    }
  };
  walk(dir);
  return [...found].sort();
}

const firstLine = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0] : String(e));

type Engine = { name: () => string; launch: () => Promise<WarmBrowser> };

/**
 * The first of `engines` that launches. When none does, it rejects with each one's first error
 * line, so a broken launch reads differently from an engine that isn't installed.
 */
export async function launchFirst(engines: Engine[]): Promise<WarmBrowser> {
  const errors: string[] = [];
  for (const engine of engines) {
    try {
      return await engine.launch();
    } catch (e) {
      errors.push(`${engine.name()}: ${firstLine(e)}`);
    }
  }
  throw new Error(errors.join("; "));
}

/** Chromium, else WebKit (nightly tile specs install WebKit only). */
async function launchInstalled(): Promise<WarmBrowser> {
  const { chromium, webkit } = await import("@playwright/test");
  return launchFirst([chromium, webkit]);
}

/**
 * Loads the tile world once, before any worker starts, so the first test of each worker and
 * engine doesn't pay for the dev server's cold transforms: Vite caches them per server, so one
 * warm page serves both engines. It opens the world, waits for the viewer's saved state, and
 * imports the modules the tile specs evaluate. It never fails the run: it logs one line and
 * resolves, whether it warmed, skipped, failed or ran out of time, and the tests start cold.
 */
export async function warmMockServer(baseURL: string, options: WarmOptions = {}): Promise<void> {
  const {
    launch = launchInstalled,
    deadlineMs = WARM_DEADLINE_MS,
    modules = tileSpecModules,
    log = logLine,
  } = options;
  if (process.env.BASE_URL) return log("skipped: BASE_URL names a server this run did not start");
  const started = Date.now();
  const left = () => Math.max(1, started + deadlineMs - Date.now());
  let browser: WarmBrowser | undefined;
  const warm = async () => {
    try {
      browser = await launch();
    } catch (e) {
      return `skipped: no engine launches here (${firstLine(e)})`;
    }
    const page = await browser.newPage({ baseURL });
    await page.goto(WORLD, { timeout: left() });
    await page.waitForFunction(
      () => {
        const s = window.__stores?.useViewerStore.getState();
        return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
      },
      undefined,
      { timeout: left() },
    );
    const wanted = modules();
    const failed = await page.evaluate(async (modules) => {
      const results = await Promise.allSettled(modules.map((m) => import(/* @vite-ignore */ m)));
      return modules.filter((_, i) => results[i].status === "rejected");
    }, wanted);
    return (
      `${browser.browserType().name()} loaded the tile world and ${wanted.length - failed.length} of ` +
      `${wanted.length} modules in ${Date.now() - started} ms` +
      (failed.length ? `; failed: ${failed.join(", ")}` : "")
    );
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<string>((resolve) => {
    timer = setTimeout(
      () => resolve(`gave up at its ${deadlineMs} ms deadline, tests start cold`),
      deadlineMs,
    );
  });
  const warming = warm().catch(
    (e) => `gave up after ${Date.now() - started} ms, tests start cold: ${firstLine(e)}`,
  );
  const line = await Promise.race([warming, deadline]);
  clearTimeout(timer);
  log(line);
  // Closing also ends a warm-up still running past its deadline; a launch that lands after it
  // is closed when it does.
  await browser?.close().catch(() => {});
  void warming.then(() => browser?.close().catch(() => {}));
}

export default async () => {
  const baseURL = `http://localhost:${Number(process.env.PORT ?? 5198)}`;
  await guardConfigServer(baseURL);
  await warmMockServer(baseURL);
};
