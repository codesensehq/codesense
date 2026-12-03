// SPDX-License-Identifier: MIT
/**
 * The nav search's `agent:<name>` token: it picks that agent's context in the nav's pivot, and
 * while it is typed the tree, the Changes list and the search results keep only the rows in that
 * agent's context (the pivot alone mutes the rest; the token hides it).
 */
import type { NavAgentContext } from "./nav-agent-context";

/** The search split into its free text and its `agent:` token (lower-cased, without the key). */
export function parseAgentToken(query: string): { text: string; agent?: string } {
  let agent: string | undefined;
  const text = query
    .split(/\s+/)
    .filter((word) => {
      const token = /^agent:(.+)$/i.exec(word);
      if (token) agent = token[1].toLowerCase();
      return !token;
    })
    .join(" ");
  return agent ? { text, agent } : { text: query };
}

/** The agent a token names: an exact name first, then a name it starts, then one it is in. */
export function findAgentByToken<T extends { name: string }>(
  agents: readonly T[],
  token: string,
): T | undefined {
  const name = (a: T) => a.name.trim().toLowerCase();
  return (
    agents.find((a) => name(a) === token) ??
    agents.find((a) => name(a).startsWith(token)) ??
    agents.find((a) => name(a).includes(token))
  );
}

/** Keeps a row when its path is in the agent's context (in, or a folder with some of it in). */
export function agentPathFilter(
  context: Pick<NavAgentContext, "relOf" | "membership">,
): (absPath: string) => boolean {
  return (absPath) => {
    const rel = context.relOf(absPath);
    return rel !== null && context.membership(rel).state !== "out";
  };
}
