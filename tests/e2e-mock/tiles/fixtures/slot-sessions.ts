// SPDX-License-Identifier: MIT
import type { Page } from "@playwright/test";

/** Terminal sessions and the backend calls that start or end them, for specs that check a slot's
 *  hide and show leaves every PTY as it was. */

const STORE = "/src/shared/stores/viewer-store.ts";

/** Every open workspace's terminal sessions, shown and hidden, by workspace. */
export const sessions = (page: Page, teamKey: string) =>
  page.evaluate(
    async ([store, teamKey]) => {
      const { selectWorkspaceTabs, selectHiddenTerminalTabs } = await import(
        /* @vite-ignore */ store
      );
      const s = window.__stores!.useViewerStore.getState();
      return Object.fromEntries(
        (s.workspaces[teamKey] ?? []).map((ws: { id: string }) => [
          ws.id,
          [
            ...selectWorkspaceTabs(s, teamKey, ws.id),
            ...selectHiddenTerminalTabs(s, teamKey, ws.id),
          ].map((tab: { sessionId: string }) => tab.sessionId),
        ]),
      );
    },
    [STORE, teamKey] as const,
  );

/** The backend calls that start or end a session or its process. */
export const SESSION_CALLS = /^(terminal_|kill_session|end_unowned_terminal_session|spawn)/;

/** Records every backend call from now on into `window.__slotIpc`. */
export const watchIpc = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => unknown };
      __slotIpc: string[];
    };
    w.__slotIpc = [];
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, ...rest) => {
      w.__slotIpc.push(cmd);
      return invoke(cmd, ...rest);
    };
  });
export const sessionCalls = (page: Page) =>
  page.evaluate(
    (calls) =>
      (window as unknown as { __slotIpc: string[] }).__slotIpc.filter((cmd) =>
        new RegExp(calls).test(cmd),
      ),
    SESSION_CALLS.source,
  );
