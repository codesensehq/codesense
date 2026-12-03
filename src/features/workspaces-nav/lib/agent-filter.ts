// SPDX-License-Identifier: MIT
/**
 * The Agents view's search: free text matches an agent's name and description, and `team:<name>`
 * keeps the agents of a team whose name (or org/team) contains it.
 */
import type { AgentRow } from "@/tauri/commands";

export function agentFilter(
  query: string,
):
  | ((row: Pick<AgentRow, "name" | "description" | "scope" | "org" | "team">) => boolean)
  | undefined {
  const text: string[] = [];
  let team: string | undefined;
  for (const word of query.trim().toLowerCase().split(/\s+/)) {
    const token = /^team:(.+)$/.exec(word);
    if (token) team = token[1];
    else if (word) text.push(word);
  }
  const q = text.join(" ");
  if (!q && !team) return undefined;
  return (row) =>
    (!q || `${row.name}\n${row.description}`.toLowerCase().includes(q)) &&
    (!team || (row.scope === "team" && `${row.org}/${row.team}`.toLowerCase().includes(team)));
}
