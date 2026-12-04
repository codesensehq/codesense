// SPDX-License-Identifier: MIT
import type { Page } from "@playwright/test";

/**
 * Runs the registered shortcut action `id` as the native menu or its chord would: a synthetic key
 * press reaches no shortcut listener in the mock, so this calls the action's `run()` through
 * `findShortcutAction`. Throws when no action has that id.
 */
export const runShortcut = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const registry = "/src/shared/lib/shortcuts/registry.ts";
    const { findShortcutAction } = await import(/* @vite-ignore */ registry);
    const action = findShortcutAction(id);
    if (!action) throw new Error(`no shortcut action ${id}`);
    await action.run();
  }, id);
