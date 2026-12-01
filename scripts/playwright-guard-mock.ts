// SPDX-License-Identifier: MIT
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium, webkit, type Browser } from "@playwright/test";
import { guardConfigServer } from "./playwright-worktree-guard";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TILES_DIR = path.join(REPO_ROOT, "tests/e2e-mock/tiles");
/** The tile specs' world: the agents team with tiles on and its team worker. */
const WORLD = "/?agents=team&tiles=on&worker=1";
const WARM_TIMEOUT_MS = 120_000;

const log = (line: string) => console.log(`[mock warm-up] ${line}`);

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

async function launchInstalled(): Promise<Browser | undefined> {
  for (const engine of [chromium, webkit]) {
    try {
      return await engine.launch();
    } catch {
      // Not installed here (nightly tile specs install WebKit only); try the next.
    }
  }
  return undefined;
}

/**
 * Loads the tile world once, before any worker starts, so the first test of each worker and
 * engine doesn't pay for the dev server's cold transforms: Vite caches them per server, so one
 * warm page serves both engines. It opens the world, waits for the viewer's saved state, and
 * imports the modules the tile specs evaluate. It never fails the run: on any error it logs one
 * line and the tests start cold.
 */
export async function warmMockServer(baseURL: string): Promise<void> {
  if (process.env.BASE_URL) return log("skipped: BASE_URL names a server this run did not start");
  const started = Date.now();
  const browser = await launchInstalled();
  if (!browser) return log("skipped: neither chromium nor webkit launches here");
  try {
    const page = await browser.newPage({ baseURL });
    page.setDefaultTimeout(WARM_TIMEOUT_MS);
    await page.goto(WORLD, { timeout: WARM_TIMEOUT_MS });
    await page.waitForFunction(() => {
      const s = window.__stores?.useViewerStore.getState();
      return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
    });
    const modules = tileSpecModules();
    const failed = await page.evaluate(async (modules) => {
      const results = await Promise.allSettled(modules.map((m) => import(/* @vite-ignore */ m)));
      return modules.filter((_, i) => results[i].status === "rejected");
    }, modules);
    log(
      `${browser.browserType().name()} loaded the tile world and ${modules.length - failed.length} of ` +
        `${modules.length} modules in ${Date.now() - started} ms` +
        (failed.length ? `; failed: ${failed.join(", ")}` : ""),
    );
  } catch (e) {
    log(
      `gave up after ${Date.now() - started} ms, tests start cold: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
    );
  } finally {
    await browser.close().catch(() => {});
  }
}

export default async () => {
  const baseURL = `http://localhost:${Number(process.env.PORT ?? 5198)}`;
  await guardConfigServer(baseURL);
  await warmMockServer(baseURL);
};
