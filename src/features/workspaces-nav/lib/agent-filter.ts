// SPDX-License-Identifier: MIT
/** The Agents view's search: free text matches an agent's name and description. */
import type { AgentRow } from "@/tauri/commands";

export function agentFilter(
  query: string,
): ((row: Pick<AgentRow, "name" | "description">) => boolean) | undefined {
  const q = query.trim().toLowerCase().split(/\s+/).join(" ");
  if (!q) return undefined;
  return (row) => `${row.name}\n${row.description}`.toLowerCase().includes(q);
}
