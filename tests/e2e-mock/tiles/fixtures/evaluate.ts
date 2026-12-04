// SPDX-License-Identifier: MIT
import type { Page } from "@playwright/test";

/**
 * `page.evaluate` for the tile specs' store calls, the ones that `import()` an app module in the
 * page. Now and then (more often on a loaded runner) Chromium answers one with "Execution context
 * was destroyed" while the page stays put: Playwright reports any protocol failure of the call
 * that way, not only a navigation. This waits for the page's load state and runs the call once
 * more. Any other error, or a second failure, goes to the test as it is.
 *
 * The call may have run in the page before its answer was lost, so a body passed here must be
 * safe to run twice: a second run leaves the page as the first did and answers the same.
 */
const DESTROYED = "Execution context was destroyed";

/** Where a body that changes the page keeps its answer by a call id the spec passes, so its
 *  second run answers that instead of acting again. */
export type Answers = Window & { __openAnswers?: Record<string, unknown> };

export async function evaluateRetried<R, Arg>(
  page: Page,
  fn: (arg: Arg) => R | Promise<R>,
  arg: Arg,
): Promise<R> {
  const run = () => page.evaluate(fn as never, arg) as Promise<R>;
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(DESTROYED)) throw error;
    await page.waitForLoadState("load");
    return run();
  }
}
