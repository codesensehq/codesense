// SPDX-License-Identifier: MIT
/**
 * A whole-module mock of `@/tauri/commands` that stays in step with it: every function the real
 * module exports is a `vi.fn()` that rejects, as a command with no backend does, and every other
 * export is the real one, with `stubs` on top. The app's reads already handle a failed command,
 * so a rejection is quieter than a made-up value they can't read. A test that mocks the module this way names only the commands it cares
 * about, and a command added to the module later is stubbed with no edit here, so an import of
 * it never fails the suite.
 */
import { vi } from "vitest";

type Commands = typeof import("@/tauri/commands");

export function tauriCommandsMock(
  real: Commands,
  stubs: Record<string, unknown> = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(real))
    out[name] =
      typeof value === "function"
        ? vi.fn(() => Promise.reject(new Error(`${name} is not stubbed in this test`)))
        : value;
  return { ...out, ...stubs };
}
