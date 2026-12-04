// SPDX-License-Identifier: MIT
import { test, type Page } from "@playwright/test";

/**
 * `page.evaluate` for the tile specs' store calls, the ones that `import()` an app module in the
 * page. Now and then (more often on a loaded runner) Chromium answers one with "Execution context
 * was destroyed" while the page stays put: Playwright reports any protocol failure of the call
 * that way, not only a navigation. This waits for the page's load state and runs the call once
 * more, noting the retry on the test so reports show how often it fires.
 *
 * What goes to the test as it is: any other error, a second failure, and a lost answer when the
 * page holds a new document afterwards. A document is told by its `performance.timeOrigin`, read
 * before the call and again after the load state, so a reload or navigation that replaced the
 * page during the call is rethrown on both engines, whichever order the engine reports the lost
 * answer and the navigation in. A navigation that only starts after that second read is not
 * caught: the retry runs in whichever document the page holds by then, so it may fail and go to
 * the test, or, if the new document has already committed, answer from it.
 *
 * The call may have run in the page before its answer was lost, so a body passed here must be
 * safe to run twice: a second run leaves the page as the first did and answers the same.
 */
const DESTROYED =
  /^page\.evaluate: Execution context was destroyed, most likely because of a navigation\.?$/;

const lostAnswer = (error: unknown) =>
  error instanceof Error && DESTROYED.test(error.message.split("\n")[0]);

/** Where a body that changes the page keeps its answer by a call id the spec passes, so its
 *  second run answers that instead of acting again. */
export type Answers = Window & { __openAnswers?: Record<string, unknown> };

/** The page's document, by its `performance.timeOrigin`. A read is safe to run twice, so a lost
 *  answer here is read once more after the load state. */
async function documentOf(page: Page): Promise<number> {
  const read = () => page.evaluate(() => performance.timeOrigin);
  try {
    return await read();
  } catch (error) {
    if (!lostAnswer(error)) throw error;
    await page.waitForLoadState("load");
    return read();
  }
}

export async function evaluateRetried<R, Arg>(
  page: Page,
  fn: (arg: Arg) => R | Promise<R>,
  arg: Arg,
): Promise<R> {
  const run = () => page.evaluate(fn as never, arg) as Promise<R>;
  const before = await documentOf(page);
  try {
    return await run();
  } catch (error) {
    if (!lostAnswer(error)) throw error;
    await page.waitForLoadState("load");
    if ((await documentOf(page)) !== before) throw error;
    test.info().annotations.push({ type: "evaluate-retry", description: "lost answer, ran again" });
    return run();
  }
}
