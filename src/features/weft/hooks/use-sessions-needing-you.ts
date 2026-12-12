// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import { AGENT_STATUS_WORDS } from "@/shared/lib/agent-status-config";

import {
  type NeedsYouKind,
  type SessionNeedsYou,
  useNeedsYouList,
} from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { selectSessionHome, useViewerStore } from "@/shared/stores/viewer-store";
import type { SessionProgress, ViewerState, Workspace } from "@/shared/stores/viewer-store";
import { workspaceDisplayLabel } from "@/shared/lib/worktree";

/**
 * An open agent session that is waiting on the user, by the one shared definition
 * (`selectSessionNeedsYou`, anchored to the dot, seen or not): a pending
 * `ask_user` question, a crash, a failure, or a permission prompt. Includes Hidden
 * tabs and hidden agents (`hidden`) and tray-minimized workspaces.
 */
export interface SessionNeedingYou {
  sessionId: string;
  teamKey: string;
  workspaceId: string;
  tabId: string;
  /** Not on screen: a Hidden tab, or a hidden agent. */
  hidden: boolean;
  kind: NeedsYouKind;
  seen: boolean;
  /** The workspace's name ({@link workspaceLabel}). */
  label: string;
  /** The terminal tab's name, for telling two sessions of one workspace apart; empty
   *  when the tab has none. */
  tabName: string;
  /** Why it waits, in plain words (see {@link waitingReason}). */
  reason: string;
}

/**
 * Why a session waits, in the status marks' words: a question, a crash or an
 * error by name; for a permission, the agent's own blocked note, "Blocked" when it
 * reported blocked without one, else the waiting word (a prompt is open).
 */
export function waitingReason(kind: NeedsYouKind, progress: SessionProgress | undefined): string {
  if (kind === "question") return AGENT_STATUS_WORDS["awaiting-answer"];
  if (kind === "crashed") return "Crashed";
  if (kind === "failed") return "Error";
  if (kind === "attention") return "Needs you";
  if (kind === "startup") return "Waiting on a startup screen";
  if (kind === "permission") return AGENT_STATUS_WORDS.paused;
  const note = progress?.phase === "blocked" ? progress.note?.trim() : undefined;
  return note ? `Blocked: ${note}` : "Blocked";
}

/** What an alert calls a workspace it cannot name. */
const UNNAMED_WORKSPACE = "Workspace";

/** A name fit to show the person, trimmed: never blank, never a raw `cw_` workspace id. */
export function safeLabel(name: string | null | undefined): string | undefined {
  const trimmed = name?.trim();
  return trimmed && !trimmed.startsWith("cw_") ? trimmed : undefined;
}

/** What an alert calls a workspace: a context workspace's worktree name, a folder's
 *  name, a story's id or title. Never a raw id: an unnamed workspace, or one no longer
 *  open, is "Workspace". */
export function workspaceLabel(ws: Workspace | undefined): string {
  if (!ws) return UNNAMED_WORKSPACE;
  if (ws.kind === "context") return safeLabel(ws.contextWorktreeName) ?? UNNAMED_WORKSPACE;
  // A plain folder workspace is named like its tile, never by its raw `generic:<dir>` id.
  if (ws.kind === "generic") return safeLabel(workspaceDisplayLabel(ws)) ?? UNNAMED_WORKSPACE;
  return safeLabel(ws.storyId) ?? safeLabel(ws.storyTitle) ?? UNNAMED_WORKSPACE;
}

/** Name the canonical needs-you rows for display: workspace label and tab name. */
export function labelSessionsNeedingYou(
  s: ViewerState,
  rows: readonly SessionNeedsYou[],
): SessionNeedingYou[] {
  return rows.map((row) => {
    const home = selectSessionHome(s, row.sessionId);
    return {
      ...row,
      label: workspaceLabel(home?.workspace),
      tabName: safeLabel(home?.tab.name) ?? "",
      reason: waitingReason(row.kind, s.progressBySession?.[row.sessionId]),
    };
  });
}

/**
 * The sessions waiting on the user, live, in `teamKey` (or every team when `null`),
 * oldest first — the canonical `selectSessionsNeedingYou` list, labelled.
 */
export function useSessionsNeedingYou(teamKey: string | null): SessionNeedingYou[] {
  const rows = useNeedsYouList(teamKey);
  const key = useViewerStore((s) => (s ? JSON.stringify(labelSessionsNeedingYou(s, rows)) : "[]"));
  return useMemo(() => (key ? (JSON.parse(key) as SessionNeedingYou[]) : []), [key]);
}
