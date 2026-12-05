// SPDX-License-Identifier: MIT
import type { Page } from "@playwright/test";

/** A workspace slot's own root: the area's frame, by its area id. */
export const slotRoot = (page: Page, area: string) =>
  page.locator(`[data-workspace-slot="${area}"]`);
