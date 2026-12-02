// SPDX-License-Identifier: MIT
/**
 * An agent tile while its agent comes back: "Reconnecting…" as the app starts (the session list
 * or the terminal layout not read yet), "Resuming" as a workspace opens (the agent runs, its
 * terminal not in the layout yet, or the read session list has no row for it yet, as for a lead
 * just launched). A terminal the layout holds outside the tile is not resuming: it is shown
 * elsewhere. An agent the list still has no row for `UNKNOWN_AGENT_MS` after it was read is
 * missing: the tile says it isn't running, until a row arrives. The body reports it to the tile host as loading, so the host
 * shows the tile's last frame, or its skeleton where it has none, under the label. Nothing is
 * stored: the state is read from what the app already holds.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { TileBodyContext } from "@/shared/tiling/tile-host";

import { useSessionTab, useTerminalLayoutHydrated } from "./cli-workspace/store/terminal-selectors";
import { useAgentListProjectionStore } from "./agent-list-projection";
import { isHeadlessSession } from "./agent-row-presentation";
import { handleOfAgentKey, runningSessionOfAgentKey } from "./session-of-agent-key";

export type AgentResume = "reconnecting" | "resuming" | "missing" | null;

/** How long after the session list is read an agent with no row in it stays Resuming. */
export const UNKNOWN_AGENT_MS = 10_000;

export const RESUME_LABELS = { reconnecting: "Reconnecting…", resuming: "Resuming" } as const;

export interface AgentResumeFacts {
  /** The session list is read. */
  listed: boolean;
  /** The terminal layout is read. */
  hydrated: boolean;
  /** The session list has a row for the agent. */
  known: boolean;
  /** `UNKNOWN_AGENT_MS` has passed since the list was read with no row for it. */
  expired: boolean;
  /** The session list has the agent running. */
  running: boolean;
  /** The terminal layout holds its terminal. */
  attached: boolean;
  /** It runs with no terminal. */
  headless: boolean;
}

export function agentResumeOf(facts: AgentResumeFacts): AgentResume {
  if (!facts.listed || !facts.hydrated) return "reconnecting";
  if (!facts.known) return facts.expired ? "missing" : "resuming";
  if (facts.running && !facts.attached && !facts.headless) return "resuming";
  return null;
}

/** The resume state of the agent tile `tileKey`. */
export function useAgentResume(tileKey: string): AgentResume {
  const listed = useInboxSessionsStore((s) => s.sessions !== null);
  const handle = handleOfAgentKey(tileKey);
  const headless = useAgentListProjectionStore((s) => {
    const row = s.sessions?.find((r) => r.handle === handle);
    return row !== undefined && isHeadlessSession(row);
  });
  const known = useInboxSessionsStore((s) => !!s.sessions?.some((row) => row.handle === handle));
  const [expired, setExpired] = useState(false);
  const unknown = listed && !known;
  useEffect(() => {
    if (!unknown) return;
    const timer = setTimeout(() => setExpired(true), UNKNOWN_AGENT_MS);
    return () => {
      clearTimeout(timer);
      setExpired(false);
    };
  }, [unknown]);
  const running = useInboxSessionsStore((s) => runningSessionOfAgentKey(tileKey, s.sessions) ?? "");
  const hydrated = useTerminalLayoutHydrated();
  const tab = useSessionTab(running);
  return agentResumeOf({
    listed,
    hydrated,
    known,
    expired,
    running: running !== "",
    attached: !!tab,
    headless,
  });
}

/** Reports `resume` to the tile host before paint: loading while set, else ready, so a later
 *  resume shows over the tile's last frame. Ready is said once, not on every render; with no
 *  `resume` given, nothing is said. */
export function useResumeLoading(context: TileBodyContext, resume: AgentResume | undefined) {
  const { reportLoading } = context;
  const reported = useRef<boolean | null>(null);
  const loading = resume === undefined ? null : resume === "reconnecting" || resume === "resuming";
  useLayoutEffect(() => {
    if (loading === null || reported.current === loading) return;
    reported.current = loading;
    reportLoading(loading);
  }, [loading, reportLoading]);
}

/** An agent tile's line once its agent is missing: its name, from its key. */
export function AgentMissingLine({ tileKey }: { tileKey: string }) {
  const name = tileKey.slice(tileKey.lastIndexOf("/") + 1);
  return (
    <div
      data-agent-resume="missing"
      className="flex h-full items-center justify-center p-4 text-sm text-muted-foreground"
    >
      {`${name} isn't running.`}
    </div>
  );
}

export function AgentResumeLabel({ resume }: { resume: Exclude<AgentResume, "missing" | null> }) {
  return (
    <div
      role="status"
      data-agent-resume={resume}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center p-2"
    >
      <span className="rounded bg-background/80 px-2 py-0.5 text-xs text-muted-foreground">
        {RESUME_LABELS[resume]}
      </span>
    </div>
  );
}
