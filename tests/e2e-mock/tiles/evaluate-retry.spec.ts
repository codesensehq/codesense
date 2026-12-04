// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

import { evaluateRetried } from "./fixtures/evaluate";

/**
 * The tile specs' retried `page.evaluate` never hides a real reload: a body that reloads the page
 * while its call is pending loses its answer, and that goes to the test, though a second run
 * would answer.
 */

test("a reload during a retried evaluate goes to the test, never runs again @p0", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForLoadState("load");
  await page.evaluate(() => sessionStorage.removeItem("evaluate-retry-probe"));
  const call = evaluateRetried(
    page,
    (key) => {
      // A second run, in the reloaded page, would answer.
      if (sessionStorage.getItem(key)) return "ran again";
      sessionStorage.setItem(key, "reloaded");
      setTimeout(() => location.reload(), 0);
      return new Promise<string>(() => {});
    },
    "evaluate-retry-probe",
  );
  await expect(call).rejects.toThrow(/Execution context was destroyed/);
  expect(test.info().annotations.filter((a) => a.type === "evaluate-retry")).toEqual([]);
});
