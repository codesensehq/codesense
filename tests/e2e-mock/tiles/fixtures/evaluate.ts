// SPDX-License-Identifier: MIT
import { test, type Frame, type Page } from "@playwright/test";

/**
 * `page.evaluate` for the tile specs' store calls, the ones that `import()` an app module in the
 * page. Now and then (more often on a loaded runner) Chromium answers one with "Execution context
 * was destroyed" while the page stays put: Playwright reports any protocol failure of the call
 * that way, not only a navigation. This waits for the page's load state and runs the call once
 * more, noting the retry on the test so reports show how often it fires. A main-frame navigation
 * during the call, any other error, or a second failure goes to the test as it is, so a real
 * reload of the app is never hidden.
 *
 * The call may have run in the page before its answer was lost, so a body passed here must be
 * safe to run twice: a second run leaves the page as the first did and answers the same.
 */
const DESTROYED =
  /^page\.evaluate: Execution context was destroyed, most likely because of a navigation\.?$/;

/** Where a body that changes the page keeps its answer by a call id the spec passes, so its
 *  second run answers that instead of acting again. */
export type Answers = Window & { __openAnswers?: Record<string, unknown> };

export async function evaluateRetried<R, Arg>(
  page: Page,
  fn: (arg: Arg) => R | Promise<R>,
  arg: Arg,
): Promise<R> {
  const run = () => page.evaluate(fn as never, arg) as Promise<R>;
  let navigated = false;
  const onNavigated = (frame: Frame) => {
    if (frame === page.mainFrame()) navigated = true;
  };
  page.on("framenavigated", onNavigated);
  try {
    return await run();
  } catch (error) {
    const lost = error instanceof Error && DESTROYED.test(error.message.split("\n")[0]);
    if (!lost || navigated) throw error;
    test.info().annotations.push({ type: "evaluate-retry", description: "lost answer, ran again" });
    await page.waitForLoadState("load");
    return run();
  } finally {
    page.off("framenavigated", onNavigated);
  }
}
