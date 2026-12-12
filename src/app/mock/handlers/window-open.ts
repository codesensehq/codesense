// SPDX-License-Identifier: MIT
import type { WindowOpenResult } from "@/shared/windows/window-slice";

import { MOCK_ORG_SLUG, MOCK_TEAM_NAME, WINDOW_OPEN_GROUP } from "../fixtures";
import type { HandlerRegistry } from "../mock-router";

/** The answers `?windowOpen=` picks; `opened` without it. */
const ANSWERS: Record<string, WindowOpenResult> = {
  opened: { opened: "pane-2" },
  focused: { focused: "pane-2" },
  refused: {
    refused: {
      key: { kind: "tile", team: `${MOCK_ORG_SLUG}:${MOCK_TEAM_NAME}`, id: WINDOW_OPEN_GROUP.tile },
      reason: "dirty",
    },
  },
  timedOut: { timedOut: { reason: "timeout" } },
};

/**
 * `window_open`, the open of a workspace or group in a new window. The mock has no window
 * registry, so it answers what `?windowOpen=<answer>` names and makes no window; every call's
 * arguments are kept in `window.__mockWindowOpens`, so a spec reads which file each click asked
 * for.
 */
export function windowOpenHandlers(search: string): HandlerRegistry {
  const answer = ANSWERS[new URLSearchParams(search).get("windowOpen") ?? ""] ?? ANSWERS.opened;
  const calls: unknown[] = [];
  if (typeof window !== "undefined") Object.assign(window, { __mockWindowOpens: calls });
  return {
    window_open: (args) => {
      calls.push(args);
      return answer;
    },
  };
}
