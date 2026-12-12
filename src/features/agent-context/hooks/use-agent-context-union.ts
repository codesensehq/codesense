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
/** At most this many previews run at once; each one walks folders and starts git. */
const PREVIEW_POOL = 2;

const slash = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

/** Whether a change to `changed` (an absolute path) can move `view`'s set: it is one of its
 *  files, under one of its entries, or a `.gitignore` in one of its roots. */
function touchesContext(view: AgentContextView, changed: string): boolean {
  const path = slash(changed);
  const under = (base: string) => path === base || path.startsWith(`${base}/`);
  const roots = view.roots.map((r) => slash(r.path));
  if (path.endsWith("/.gitignore") && roots.some(under)) return true;
  if (roots.some((root) => view.entries.some((e) => under(`${root}/${slash(e.path)}`)))) {
    return true;
  }
  return view.files.some((f) => {
    const root = f.root === null ? undefined : roots[f.root];
    return root !== undefined && path === `${root}/${f.logical}`;
  });
}

/**
 * Runs previews a few at a time, with at most one in flight and one queued per agent: asking
 * again while one runs only marks it to run once more when it lands.
 */
function previewQueue(run: (key: string) => Promise<unknown>): (key: string) => void {
  const running = new Set<string>();
  const waiting = new Set<string>();
  const again = new Set<string>();
  const pump = () => {
    while (running.size < PREVIEW_POOL && waiting.size > 0) {
      const key = waiting.values().next().value!;
      waiting.delete(key);
      running.add(key);
      void run(key).finally(() => {
        running.delete(key);
        if (again.delete(key)) waiting.add(key);
        pump();
      });
    }
  };
  return (key) => {
    if (running.has(key)) again.add(key);
    else waiting.add(key);
    pump();
  };
}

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
  const asked = useRef(new Map<string, number | null>());
  /** Agents whose set must be read again whatever their revision says (a change event). */
  const stale = useRef(new Set<string>());
  const [ask] = useState(() =>
    previewQueue((key) =>
      agentContextPreview(key).then(
        (next) => {
          setViews((prev) => new Map(prev).set(key, next));
          setFailedKeys((prev) => {
            if (!prev.has(key)) return prev;
            const rest = new Set(prev);
            rest.delete(key);
            return rest;
          });
        },
        () => {
          setFailedKeys((prev) => new Set(prev).add(key));
        },
      ),
    ),
  );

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
    // The paths changed in this burst; `null` once one came without a path (read every agent).
    let changed: string[] | null = [];
    keep(
      listenScoped<{ file_path?: string }>(CONTEXT_FILE_CHANGE_EVENT, "main-only", (event) => {
        const path = event.payload?.file_path;
        if (!path) changed = null;
        else changed?.push(path);
        if (settle) clearTimeout(settle);
        settle = setTimeout(() => {
          const paths = changed;
          changed = [];
          let any = false;
          for (const [k, v] of viewsRef.current) {
            if (paths && !paths.some((p) => touchesContext(v, p))) continue;
            stale.current.add(k);
            any = true;
          }
          if (any) setNonce((n) => n + 1);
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
      const revision = agent.revision ?? null;
      if (!forced && have && have.revision === agent.revision) continue;
      if (!forced && asked.current.get(agent.key) === revision) continue;
      asked.current.set(agent.key, revision);
      ask(agent.key);
    }
  }, [enabled, agents, reuse, nonce, ask]);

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
