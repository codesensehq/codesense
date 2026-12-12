// SPDX-License-Identifier: MIT
/**
 * An agent tile's one activity row, above its chat's composer: the agent's mark and state in
 * words with its time in the state and what it is doing now, wrapping to two lines. Waiting on a
 * question it reads "Waiting on you · ‹question›"; an ask only its CLI can answer reads "Waiting
 * on you" with "Open its CLI", and for a while after a timer wakes it "Woken by ‹name›" stands in for
 * what it is doing, unless a permission card above the chat already shows the ask; a crash reads Crashed with Restart, and the composer gives way to
 * "‹agent› crashed: Restart to continue". An ended agent's chat (its history) has no composer: "‹agent›
 * ended." with Start a fresh session stands in its place. Only the focused tile's row is a live
 * region.
 *
 * Every read is this session's own, so another agent's change redraws nothing here.
 */
import { useMemo, type ReactNode } from "react";
import { AGENT_STATUS_WORDS } from "@/shared/lib/agent-status-config";

import {
  useScopeMark,
  useSessionProgress,
} from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { useSessionTab } from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import { type NeedsYouItemKind, useOpenItemOf } from "@/features/weft/hooks/use-needs-you-set";
import { StatusMark } from "@/shared/components/status-mark";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { selectSessionHome, useViewerStore } from "@/shared/stores/viewer-store";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { activityLine } from "../lib/agent-list-search";
import { timerTargetKey } from "../lib/session-timers";
import { wakeName } from "../lib/wake-marker";
import { useSessionTimersStore } from "../stores/session-timers-store";
import { freshAgentSession, openAgentCli, restartCrashedAgent } from "../lib/agent-tile-actions";

type RowState = "working" | "waiting" | "input-needed" | "crashed";

// A question is answered here, in the chat; a permission ask only in the CLI. A cap, a failure
// or a merge card says so in the mark's own words.
const ROW_STATE_OF: Record<NeedsYouItemKind, RowState> = {
  question: "waiting",
  permission: "input-needed",
  capped: "working",
  failed: "working",
  merge: "working",
  attention: "working",
  blocked: "working",
};

/** The agent's mark, its state and the row's words for it, read for `sessionId` alone. */
function useAgentActivity(sessionId: string, cardShown: boolean) {
  const scope = useMemo(() => ({ sessionIds: [sessionId] }), [sessionId]);
  const { mark, label } = useScopeMark(scope);
  // Why it waits on the person, from the host's needs-you set every needs-you surface reads,
  // and from nothing else, so the row and the tab's needs marker always agree.
  const needs = useOpenItemOf(sessionId);
  // A timer's wake reads in the progress slot, as the strip caption's does.
  const machineId = useSessionTab(sessionId)?.origin?.machineId;
  const woken = useSessionTimersStore((s) => s.woken[timerTargetKey({ sessionId, machineId })]);
  const progress = useSessionProgress(sessionId);
  const now = woken ? `Woken by ${wakeName(woken.marker)}` : activityLine(progress);
  const needsState = needs.kind === null ? "working" : ROW_STATE_OF[needs.kind];
  // A permission card stands in for the waiting word: the row does not ask a second time.
  const state: RowState =
    mark === "crashed"
      ? "crashed"
      : needsState === "input-needed" && cardShown
        ? "working"
        : needsState;
  const words =
    state === "waiting"
      ? needs.question
        ? `${AGENT_STATUS_WORDS["awaiting-answer"]} · ${needs.question}`
        : AGENT_STATUS_WORDS["awaiting-answer"]
      : state === "input-needed"
        ? AGENT_STATUS_WORDS.paused
        : [label, state === "working" ? now : ""].filter(Boolean).join(" · ");
  return { mark, state, words };
}

/** Whether `sessionId`'s CLI waits on the person, from the needs-you set: what the row says is
 *  Waiting on you (a permission ask, answered only in the CLI). */
export function useCliInputNeeded(sessionId: string): boolean {
  const { kind } = useOpenItemOf(sessionId);
  return kind !== null && ROW_STATE_OF[kind] === "input-needed";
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
  cardShown = false,
  onOpenCli,
  onAnswer,
}: {
  tileKey: string;
  sessionId: string;
  /** The tile is focused: the row announces its changes. */
  live: boolean;
  /** A permission card shows this agent's ask above the chat. */
  cardShown?: boolean;
  /** Shows the agent's CLI, where an agent tile's row would flip its tile. */
  onOpenCli?: () => void;
  /** Where the question is answered outside the chat: a waiting row offers Answer. */
  onAnswer?: () => void;
}) {
  const { mark, state, words } = useAgentActivity(sessionId, cardShown);
  let action: ReactNode = null;
  if (state === "input-needed")
    action = (
      <button
        type="button"
        className="ibx-ov-pins-retry"
        onClick={onOpenCli ?? (() => openAgentCli(tileKey))}
      >
        Open its CLI
      </button>
    );
  else if (state === "waiting" && onAnswer)
    action = (
      <button type="button" className="ibx-ov-pins-retry" onClick={onAnswer}>
        Answer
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
      <span className="ibx-ov-activity-words" title={words}>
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

/** What stands in an ended agent's composer while its chat shows its history: that it ended, and
 *  Start a fresh session, when its tab can start one (`freshAgentSession`). */
export function EndedComposer({ sessionId }: { sessionId: string }) {
  const name = useAgentListProjectionStore(
    (s) => s.sessions?.find((r) => r.sessionId === sessionId)?.displayName,
  );
  const launch = useAgentStateStore((s) => s.launchBySession[sessionId]);
  const busy = useAgentStateStore((s) => s.relaunchBySession[sessionId]?.busy === true);
  const homed = useViewerStore((s) => selectSessionHome(s, sessionId) !== undefined);
  // Read again whenever the agent's row, its launch or its tab changes.
  const fresh = homed ? freshAgentSession(sessionId) : null;
  return (
    <div className="ibx-ov-closed" role="note" data-testid="agent-composer-ended">
      {name || launch?.agent || "The agent"} ended.{" "}
      {fresh && (
        <button type="button" className="ibx-ov-pins-retry" disabled={busy} onClick={fresh}>
          Start a fresh session
        </button>
      )}
    </div>
  );
}
