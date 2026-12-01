// SPDX-License-Identifier: MIT
import { SAMPLE_DAY } from "@/app/mock/sample-day";
import type { SessionListRow } from "@/tauri/commands";

export const handleOf = (h: string) => `_worker/acme/delivery/${h}`;
const STATE = { busy: "running", idle: "idle", ended: "exited" } as const;

/** The 14:02 sample day's agents as session-list rows; a `ctx/<id>` worktree names its story. */
export function sampleDayRows(): SessionListRow[] {
  return SAMPLE_DAY.agents
    .filter((a) => a.team === "delivery")
    .map((a) => ({
      sessionId: a.state === "ended" ? null : a.session,
      handle: handleOf(a.handle),
      displayName: a.name,
      state: STATE[a.state],
      launchedBy: a.launchedBy ? handleOf(a.launchedBy) : null,
      unread: 0,
      oldestUnreadAt: null,
      story: /^ctx\/(\d+)$/.exec(a.worktree ?? "")?.[1],
    })) as SessionListRow[];
}
