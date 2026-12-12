// SPDX-License-Identifier: MIT
/**
 * An agent's tab in a tile's bar: its round face from its own team, ringed by its status (green
 * with a slight pulse while it works, yellow when it needs you, green when ready, red when it
 * failed, grey when it stopped, none while idle), and an accent dot while it has arrived in the
 * background. While it waits on the person, its face carries `data-tile-tab-needs` and its
 * yellow ring is what shows it: no line or dot is added. Its model, folder and what it is doing now follow its name in the tab's tooltip
 * (`tile-tab-live.ts`); nothing about them is drawn in the bar.
 *
 * Every read is this agent's own (its session's face, mark and progress) but whether it waits on
 * the person, which it reads from the one needs-you set, so another agent's change redraws
 * nothing here unless that set changes. An agent of another team keeps its own team's
 * face; its chip is the tab's (`tabFaceOfKey`), and nothing on the tab switches team.
 */
import { Bot } from "lucide-react";
import { useMemo } from "react";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { modelLabel, useSessionRecord } from "@/features/inbox/hooks/use-session-record";
import { useSessionPrompt } from "@/features/viewer/hooks/use-session-prompt";
import {
  useScopeMark,
  useSessionProgress,
} from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { useOpenItemOf } from "@/features/weft/hooks/use-needs-you-set";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { activityLine } from "../lib/agent-list-search";
import { handleOfAgentKey, runningSessionOfAgentKey } from "../lib/session-of-agent-key";
import { useReportTileTabDetail, useTabArrived } from "../lib/tile-tab-live";
import { tabRingWith } from "../lib/tab-status-ring";
import { openCursorChat, underFace } from "@/features/presence/lib/cursor-chat-open";
import { usePresenceStore } from "@/features/presence/lib/presence-store";
import { usePresenceControl } from "@/features/presence/lib/presence-control";
import { roleKeyOf } from "@/features/presence/lib/presence-item";
import { TabFace, TabStatusRing } from "./agent-tab-label";
import { useTabFace } from "./terminal-tab-bar";

/** Whether `tileKey` is the shown tab of its tile in the team on screen (a tile holding one
 *  tab shows it). */
function useAgentTabShown(tileKey: string): boolean {
  const teamKey = useActiveTeamKey();
  return useTileCellTabs((s) => {
    const cells = cellsOfTeam(s.byTeam, teamKey);
    const cell = cellHoldingTab(cells, tileKey);
    return cell === null || tabsOf(cells, cell).active === tileKey;
  });
}

/** `path` with its home folder as `~`: the tooltip has room for the whole folder. */
function homeRelative(path: string, home: string | null | undefined): string {
  if (!home) return path;
  if (path === home) return "~";
  return path.startsWith(home) && "/\\".includes(path[home.length])
    ? `~${path.slice(home.length)}`
    : path;
}

/** What follows the agent's name in its tab's tooltip: its model, its folder and what it is
 *  doing now, each left out while it is not known. A workspace tile's terminal tab reads it too,
 *  for a shell as well (folder alone), and with `branch` adds its git branch after the folder. */
export function useAgentTabDetail(
  sessionId: string,
  handle: string | null,
  branch = false,
): string | null {
  const facts = useSessionRecord(sessionId && handle ? handle : null, sessionId || null);
  // Without the branch the tooltip shows only the folder, which a git move never changes.
  const prompt = useSessionPrompt(sessionId || undefined, undefined, { followGitMoves: branch });
  const progress = useSessionProgress(sessionId);
  const cwd = prompt?.cwd?.trim() ? prompt.cwd : null;
  const model = facts?.model ? modelLabel(facts.model) : null;
  const path = cwd ? homeRelative(cwd, prompt?.home) : null;
  const git = branch && prompt?.git && !prompt.git.detached ? prompt.git.branch : null;
  const now = activityLine(progress) || null;
  return useMemo(
    () => [model, path, git, now].filter(Boolean).join(" · ") || null,
    [model, path, git, now],
  );
}

export function AgentTabIcon({ tileKey }: { tileKey: string }) {
  const sessionId = useInboxSessionsStore(
    (s) => runningSessionOfAgentKey(tileKey, s.sessions) ?? "",
  );
  const face = useTabFace(sessionId);
  const shown = useAgentTabShown(tileKey);
  // Let use the person's apps: the present ring, read by its role as the agents list reads it.
  const role = useInboxSessionsStore((s) => {
    const row = s.sessions?.find((r) => r.sessionId === sessionId);
    return row ? roleKeyOf(row) : "";
  });
  const present = usePresenceControl({ role }).present;
  // The one needs-you set, the host's, which every needs-you surface reads.
  const needs = useOpenItemOf(sessionId).kind !== null;
  const arrived = useTabArrived(tileKey);
  useReportTileTabDetail(tileKey, useAgentTabDetail(sessionId, handleOfAgentKey(tileKey)));
  // The ring around the face, from the mark the agents list reads, in place of a corner dot; its
  // yellow is the needs-you set's, as the needs flag is.
  const status = useScopeMark({ sessionIds: sessionId ? [sessionId] : [] });
  const kind = sessionId ? tabRingWith(status.mark, needs) : null;
  const ring = kind && status.mark ? { ring: kind, mark: status.mark, label: status.label } : null;
  // An agent at work in the person's tiles: its face here opens its cursor chat, docked under it
  // (C9), rather than switching tabs.
  const atWork = usePresenceStore((s) => !!sessionId && !!s.bySession[sessionId]);
  return (
    <>
      <span
        className="relative flex items-center"
        data-tile-tab-needs={needs ? "" : undefined}
        data-agent-tab-face={atWork ? sessionId : undefined}
        onClick={
          atWork
            ? (e) => {
                e.stopPropagation();
                openCursorChat(
                  sessionId,
                  underFace(e.currentTarget.getBoundingClientRect()),
                  "tab",
                );
              }
            : undefined
        }
      >
        {face ? (
          <TabFace face={face.face} tag={face.tag} active={shown} ring={ring} present={present} />
        ) : (
          <span className="ag-tab-face" style={{ width: 22, height: 22 }}>
            <Bot size={14} className="opacity-70" />
            {ring && <TabStatusRing {...ring} />}
          </span>
        )}
        {arrived && (
          <span
            data-tile-tab-arrived=""
            className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-primary"
          />
        )}
      </span>
    </>
  );
}
