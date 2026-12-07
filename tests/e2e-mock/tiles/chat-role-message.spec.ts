// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

// A role's message and the `@` list in the story chat in the app (`?harness=gif-composer&role=1`):
// the builder session also speaks as the coordinator role. The row shows the role's name with a
// persona name, a role chip, and who holds it on hover; the `@` list names the team's roles
// before the room's sessions, and a session named like a role is labelled "(session)".

test("a role's message shows its name, chip and holder @p0", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/?harness=gif-composer&role=1&w=500&h=640");
  const name = page.getByTestId("workspace-chat-role-name");
  await expect(name).toHaveText("Coordinator · Ada");
  await expect(name).toHaveAttribute("title", "held by builder · build claude@4f2a1c");
  await expect(page.getByTestId("workspace-chat-role-chip")).toHaveText("role");
  await name.hover();
  // The plain messages carry neither.
  await expect(page.getByTestId("workspace-chat-role-chip")).toHaveCount(1);
});

test("@ lists the roles first, then the sessions, with a clash labelled @p0", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/?harness=gif-composer&role=1&w=500&h=640");
  const box = page.getByLabel("Compose message");
  await box.click();
  await box.pressSequentially("@");
  const options = page.getByRole("option");
  await expect(options.locator("span:first-child")).toHaveText([
    "Coordinator",
    "Dev",
    "builder",
    "Dev (session)",
  ]);
  await box.pressSequentially("dev");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(box).toHaveValue("@session:Dev ");
});
