// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, useState } from "react";

import { useAgentsStore } from "@/features/agents/stores/agents-store";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { agentContextPreview, type AgentContextView } from "@/tauri/commands";
import { AGENTS_CHANGED_EVENT, CONTEXT_FILE_CHANGE_EVENT } from "@/tauri/events";

import { unionMembership, type ContextMembership } from "../lib/agent-context-model";
import type { PivotAgent } from "./use-agent-context";

/** What the nav's "Agent context" filter reads: the union of the team's agents' launch sets. */
export interface AgentContextUnion {
  /** Membership over content-relative paths; `null` until every agent's set has resolved. */
  membership: ((rel: string) => ContextMembership) | null;
  /** The sets are still resolving (or the agent list has not landed). */
  resolving: boolean;
  /** An agent's preview failed: the union is unknown, so nothing may be hidden on it. */
  failed: boolean;
}

/** The union with the resolver that maps a nav row's path to its content-relative path. */
export interface NavAgentContextUnion extends AgentContextUnion {
  relOf: (absPath: string) => string | null;
}

const FILE_CHANGE_SETTLE_MS = 300;

/**
 * The nav's "Agent context" union for one team: each non-archived team agent's team-workspace
 * want set (`agent_context_preview`, no repo), read once per `key@revision` and read again when an
 * agent or a context file changes, as the pivot does. Resolves only while `enabled` (the Files
 * view is on screen). `pivotView` is the pivot's own view of the picked agent, so that agent is
 * not resolved twice. A set that is still resolving or failed leaves `membership` null: the
 * caller shows everything rather than guess.
 */
export function useAgentContextUnion(
  agents: readonly PivotAgent[],
  enabled: boolean,
  pivotView: AgentContextView | null = null,
): AgentContextUnion {
  // Only the team-workspace set stands for an agent's launch set (a repo's is its own).
  const reuse = pivotView && !pivotView.repo ? pivotView : null;
  const listLanded = useAgentsStore((s) => s.rows !== null);
  const [views, setViews] = useState<ReadonlyMap<string, AgentContextView>>(new Map());
  const [failedKeys, setFailedKeys] = useState<ReadonlySet<string>>(new Set());
  const [nonce, setNonce] = useState(0);
  const viewsRef = useRef(views);
  useEffect(() => {
    viewsRef.current = views;
  }, [views]);
  const asked = useRef(new Map<string, string>());
  /** Agents whose set must be read again whatever their revision says (a change event). */
  const stale = useRef(new Set<string>());

  // A set is read again when an agent or a file under its context changes.
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const keep = (p: Promise<() => void>) =>
      void p.then((fn) => (disposed ? fn() : unlisteners.push(fn))).catch(() => {});
    keep(
      listenScoped<{ key?: string }>(AGENTS_CHANGED_EVENT, "every-window", (event) => {
        const key = event.payload?.key;
        if (key) stale.current.add(key);
        else for (const k of viewsRef.current.keys()) stale.current.add(k);
        setNonce((n) => n + 1);
      }),
    );
    let settle: ReturnType<typeof setTimeout> | null = null;
    keep(
      listenScoped(CONTEXT_FILE_CHANGE_EVENT, "main-only", () => {
        if (settle) clearTimeout(settle);
        settle = setTimeout(() => {
          for (const k of viewsRef.current.keys()) stale.current.add(k);
          setNonce((n) => n + 1);
        }, FILE_CHANGE_SETTLE_MS);
      }),
    );
    return () => {
      disposed = true;
      if (settle) clearTimeout(settle);
      unlisteners.forEach((fn) => fn());
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    for (const agent of agents) {
      if (reuse?.key === agent.key) continue;
      const have = viewsRef.current.get(agent.key);
      const forced = stale.current.delete(agent.key);
      const id = `${agent.key}@${agent.revision ?? "?"}${forced ? `#${nonce}` : ""}`;
      if (!forced && have && have.revision === agent.revision) continue;
      if (!forced && asked.current.get(agent.key) === id) continue;
      asked.current.set(agent.key, id);
      agentContextPreview(agent.key).then(
        (next) => {
          if (asked.current.get(agent.key) !== id) return;
          setViews((prev) => new Map(prev).set(agent.key, next));
          setFailedKeys((prev) => {
            if (!prev.has(agent.key)) return prev;
            const rest = new Set(prev);
            rest.delete(agent.key);
            return rest;
          });
        },
        () => {
          if (asked.current.get(agent.key) !== id) return;
          setFailedKeys((prev) => new Set(prev).add(agent.key));
        },
      );
    }
  }, [enabled, agents, reuse, nonce]);

  return useMemo<AgentContextUnion>(() => {
    if (!listLanded) return { membership: null, resolving: true, failed: false };
    const sets: AgentContextView[] = [];
    let missing = false;
    let failed = false;
    for (const agent of agents) {
      const set = reuse?.key === agent.key ? reuse : views.get(agent.key);
      if (failedKeys.has(agent.key)) failed = true;
      else if (!set) missing = true;
      if (set) sets.push(set);
    }
    if (failed || missing) return { membership: null, resolving: missing && !failed, failed };
    return { membership: unionMembership(sets), resolving: false, failed: false };
  }, [listLanded, agents, reuse, views, failedKeys]);
}
