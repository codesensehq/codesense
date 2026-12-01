// SPDX-License-Identifier: MIT
/**
 * What a crashed agent's tile says and does: why it stopped, its last lines, the lead that
 * launched it and when CodeSense told that lead (the crash notice, read back from the lead's
 * inbox), and its Ask and Restart.
 *
 * Restart relaunches the agent in its shell when the shell still runs and its launch line is
 * known, as the ended bar's Relaunch does; otherwise it opens the launch sheet filled in from the
 * ended run, as the ended placeholder's Resume does.
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";

import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";
import { loadSessionInbox } from "@/features/inbox/api";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { relaunchAgentInLiveShell } from "@/shared/lib/agent-session-launcher";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import type { ConversationMessage } from "@/tauri/commands";

import { openAgentInboxForRow } from "./agent-inbox-actions";
import { useAgentListProjectionStore } from "./agent-list-projection";
import { agentKeyOfRevision } from "./agent-rows";
import { handleOfAgentKey } from "./session-of-agent-key";
import { useTerminalLastLines } from "./agent-last-lines";
import { runRestart } from "./terminal-restart";
import { crashReason } from "./tile-problems";

/** Who CodeSense's own notes come from (Rust `note_to_session_with`). */
export const CRASH_NOTICE_SENDER = "codesense";

/** When CodeSense told `lead` that `session` crashed: the newest crash notice since `sinceMs`.
 *  A notice's click opens the crashed session, which is how it names the crash. */
export function crashNoticeTime(
  messages: readonly ConversationMessage[],
  { lead, session, sinceMs }: { lead: string; session: string; sinceMs: number | null },
): number | null {
  let told: number | null = null;
  for (const m of messages) {
    if (m.from !== CRASH_NOTICE_SENDER || m.to !== lead) continue;
    if (m.onClick?.type !== "goto-agent" || m.onClick.agent_id !== session) continue;
    if (sinceMs !== null && m.createdAtMs < sinceMs) continue;
    if (told === null || m.createdAtMs > told) told = m.createdAtMs;
  }
  return told;
}

/** The last `n` lines of `text` that say something, each trimmed at its end. */
export function lastLinesOf(text: string, n: number): string[] {
  const lines = text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "");
  return lines.slice(Math.max(0, lines.length - n));
}

/** The lead that launched a crashed agent, and when it was told; `toldAtMs` null while unknown. */
export interface CrashLead {
  handle: string;
  name: string;
  toldAtMs: number | null;
}

export interface AgentCrashFacts {
  agent: string;
  reason: string;
  lead: CrashLead | null;
  lastLines: string[] | null;
  restart(): void;
  ask(): void;
}

const nameOfHandle = (handle: string) => handle.split("/").pop() || handle;

/** When the crash notice reached `lead`, read once per crash from its inbox. */
function useToldAt(lead: string | null, session: string, sinceMs: number | null): number | null {
  const [told, setTold] = useState<{ key: string; at: number | null } | null>(null);
  const key = `${lead}\n${session}\n${sinceMs}`;
  useEffect(() => {
    if (!lead) return;
    let live = true;
    loadSessionInbox(lead)
      .then(({ dto }) => {
        if (live) setTold({ key, at: crashNoticeTime(dto.messages, { lead, session, sinceMs }) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, lead, session, sinceMs]);
  return told?.key === key ? told.at : null;
}

/** The crash facts of the agent `tileKey` names, running (or last run) as `sessionId`. */
export function useAgentCrashFacts(tileKey: string, sessionId: string): AgentCrashFacts {
  const handle = handleOfAgentKey(tileKey) ?? "";
  const listed = useInboxSessionsStore(
    useShallow((s) => {
      const row = s.sessions?.find((r) => r.handle === handle);
      return { name: row?.displayName ?? null, launchedBy: row?.launchedBy ?? null };
    }),
  );
  const row = useAgentListProjectionStore((s) => s.sessions?.find((r) => r.handle === handle));
  const leadHandle = row?.launchedBy ?? listed.launchedBy;
  const leadName = useAgentListProjectionStore(
    (s) => s.sessions?.find((r) => r.handle === leadHandle)?.displayName ?? null,
  );
  const exit = useAgentStateStore((s) => {
    const signal = s.bySession[sessionId]?.t2?.signal;
    return signal?.kind === "exited" ? signal : null;
  });
  const layoutExit = useAgentStateStore((s) => s.exitBySession[sessionId]);
  const launch = useAgentStateStore((s) => s.launchBySession[sessionId]);
  const lastLines = useTerminalLastLines(sessionId || null);
  const sinceMs = row?.statusSinceMs ?? null;
  const toldAtMs = useToldAt(leadHandle ?? null, sessionId, sinceMs);

  const agent = listed.name ?? row?.displayName ?? launch?.agent ?? nameOfHandle(handle);
  const how = exit ?? layoutExit ?? null;
  const reason = crashReason(
    how ? { code: how.code ?? null, signal: how.signal ?? null } : null,
    row?.endReason ?? null,
  );
  const lead = useMemo<CrashLead | null>(
    () =>
      leadHandle
        ? { handle: leadHandle, name: leadName ?? nameOfHandle(leadHandle), toldAtMs }
        : null,
    [leadHandle, leadName, toldAtMs],
  );

  const restart = () => {
    const shellLives = row?.alive === true && !layoutExit;
    if (shellLives && launch && !launch.exec) {
      runRestart(sessionId, "Relaunch", () => relaunchAgentInLiveShell(sessionId, launch.line));
      return;
    }
    const ref = tileRefOfKey(tileKey);
    if (ref?.kind !== "agent") return;
    openLaunchSheet({
      teamKey: buildTeamKey(ref.org, ref.team),
      agentKey: agentKeyOfRevision(row?.agentRevision) ?? undefined,
      name: agent,
      role: row?.role ?? undefined,
      managerHandle: leadHandle ?? undefined,
      storyId: row?.story ?? undefined,
      task: row?.startedWith ?? undefined,
      face: row?.avatar ?? undefined,
    });
  };

  const ask = () => {
    if (!lead) return;
    const leadRow = useAgentListProjectionStore
      .getState()
      .sessions?.find((r) => r.handle === lead.handle);
    void (
      leadRow ? openAgentInboxForRow(leadRow, undefined, { compose: true }) : Promise.resolve(false)
    ).then((opened) => {
      if (!opened) toast.info(`${lead.name} isn't running.`);
    });
  };

  return { agent, reason, lead, lastLines, restart, ask };
}
