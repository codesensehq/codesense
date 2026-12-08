// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { agentReadRoles, type RoleQueue } from "@/tauri/commands";

const READ_DEBOUNCE_MS = 250;

/** The existing role read model: inspection only, scoped to the queue's own team. */
export function useRoleQueues(teamKey: string) {
  const [state, setState] = useState<{
    teamKey: string;
    queues: RoleQueue[];
    error: string | null;
  }>({ teamKey, queues: [], error: null });
  useEffect(() => {
    let current = true;
    const [org, team] = teamKey.split(":");
    if (!org || !team || team === "_none") return;
    const load = async () => {
      try {
        const result = await agentReadRoles({ org, team }, undefined, 1);
        if (current) setState({ teamKey, queues: result.roles, error: null });
      } catch (e) {
        if (current)
          setState((s) => ({
            teamKey,
            queues: s.teamKey === teamKey ? s.queues : [],
            error: String(e),
          }));
      }
    };
    void load();
    // A burst of state changes is one re-read.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(pending);
      pending = setTimeout(() => void load(), READ_DEBOUNCE_MS);
    };
    const stop = listenScoped("agent-state-changed", "every-window", later).catch(() => () => {});
    const timer = setInterval(() => void load(), 20_000);
    return () => {
      current = false;
      clearInterval(timer);
      clearTimeout(pending);
      // A window torn down first has no bridge left to unlisten through.
      void stop.then((f) => f()).catch(() => {});
    };
  }, [teamKey]);
  return state.teamKey === teamKey ? state : { teamKey, queues: [], error: null };
}
