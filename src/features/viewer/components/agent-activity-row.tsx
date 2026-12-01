// SPDX-License-Identifier: MIT
/**
 * An agent tile's one activity row, above its chat's composer: the agent's mark and state in
 * words with its time in the state and what it is doing now, wrapping to two lines. Waiting on a
 * question it reads "Waiting for you · ‹question›"; an ask only its CLI can answer reads "Input
 * needed" with "Open its CLI"; a crash reads Crashed with Restart, and the composer gives way to
 * "‹agent› crashed: Restart to continue". Only the focused tile's row is a live region.
 *
 * Every read is this session's own, so another agent's change redraws nothing here.
 */
import { useMemo, type ReactNode } from "react";

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import {
  useScopeMark,
  useSessionProgress,
} from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { type NeedsYouItemKind, useOpenItemOf } from "@/features/weft/hooks/use-needs-you-set";
import { StatusMark } from "@/shared/components/status-mark";
import { questionFor } from "@/shared/lib/managed-session";
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";

import { activityLine } from "../lib/agent-list-search";
import { openAgentCli, restartCrashedAgent } from "../lib/agent-tile-actions";

type RowState = "working" | "waiting" | "input-needed" | "crashed";

// A question is answered here, in the chat; a permission ask only in the CLI. A cap, a failure
// or a merge card says so in the mark's own words.
const ROW_STATE_OF: Record<NeedsYouItemKind, RowState> = {
  question: "waiting",
  permission: "input-needed",
  capped: "working",
  failed: "working",
  merge: "working",
};

/** The agent's mark, its state in words and its state, read for `sessionId` alone. */
function useAgentActivity(sessionId: string) {
  const scope = useMemo(() => ({ sessionIds: [sessionId] }), [sessionId]);
  const { mark, label } = useScopeMark(scope);
  // Why it waits on the person, from the host's needs-you set every needs-you surface reads.
  const needs = useOpenItemOf(sessionId);
  const awaiting = useAgentListProjectionStore(
    (s) =>
      s.sessions?.find((r) => r.sessionId === sessionId)?.effectiveStatus === "awaiting-answer",
  );
  const asked = useManagedSessionStore((s) => questionFor(s.pendingAsks, sessionId));
  const question = needs.question ?? asked;
  const now = activityLine(useSessionProgress(sessionId));
  const fromSet = needs.kind === null ? "working" : ROW_STATE_OF[needs.kind];
  const state: RowState =
    mark === "crashed"
      ? "crashed"
      : fromSet === "working" && asked && awaiting
        ? "waiting"
        : fromSet;
  const words =
    state === "waiting"
      ? question
        ? `Waiting for you · ${question}`
        : "Waiting for you"
      : state === "input-needed"
        ? "Input needed"
        : [label, state === "working" ? now : ""].filter(Boolean).join(" · ");
  return { mark, label, state, words };
}

/** Whether `sessionId`'s agent has crashed (its composer closes). */
export function useAgentCrashed(sessionId: string): boolean {
  const scope = useMemo(() => ({ sessionIds: [sessionId] }), [sessionId]);
  return useScopeMark(scope).mark === "crashed";
}

export function AgentActivityRow({
  tileKey,
  sessionId,
  live,
}: {
  tileKey: string;
  sessionId: string;
  /** The tile is focused: the row announces its changes. */
  live: boolean;
}) {
  const { mark, label, state, words } = useAgentActivity(sessionId);
  let action: ReactNode = null;
  if (state === "input-needed")
    action = (
      <button type="button" className="ibx-ov-pins-retry" onClick={() => openAgentCli(tileKey)}>
        Open its CLI
      </button>
    );
  else if (state === "crashed")
    action = (
      <button
        type="button"
        className="ibx-ov-pins-retry"
        onClick={() => restartCrashedAgent(sessionId)}
      >
        Restart
      </button>
    );
  return (
    <div
      className="ibx-ov-activity"
      data-testid="agent-activity-row"
      data-state={state}
      role={live ? "status" : undefined}
      aria-live={live ? "polite" : undefined}
    >
      {mark && <StatusMark mark={mark} size="md" />}
      <span className="ibx-ov-activity-words" title={label}>
        {words}
      </span>
      {action}
    </div>
  );
}

/** What stands in a crashed agent's composer. */
export function CrashedComposer({ name }: { name: string }) {
  return (
    <div className="ibx-ov-closed" role="note" data-testid="agent-composer-closed">
      {name} crashed: Restart to continue
    </div>
  );
}
