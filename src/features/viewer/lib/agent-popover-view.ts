// SPDX-License-Identifier: MIT
/**
 * The Agents pane popover's view per agent: its chat or its CLI. The popover opens on the view the
 * person last left that agent on, else on its chat, so talking to an agent is the default and the
 * raw CLI is one switch away. Remembered on this Mac, by the agent's team and handle (one handle
 * can run in two teams); a storage that can't be read or written leaves every agent on chat.
 */

export type AgentPopoverView = "chat" | "cli";

const STORAGE_KEY = "codesense.agents.popover.view";
/** At most this many agents' choices are kept: the newest win. */
const MAX_KEPT = 200;

type Saved = Record<string, AgentPopoverView>;

function agentKey(teamKey: string, handle: string): string {
  return JSON.stringify([teamKey, handle]);
}

function readAll(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Saved = {};
    for (const [key, view] of Object.entries(raw as Record<string, unknown>))
      if (view === "chat" || view === "cli") out[key] = view;
    return out;
  } catch {
    return {};
  }
}

/** The view the popover opens on for `handle` in `teamKey`: the one left last, else chat. */
export function agentPopoverView(teamKey: string, handle: string): AgentPopoverView {
  return readAll()[agentKey(teamKey, handle)] ?? "chat";
}

/** Remembers `view` as the one the popover opens on for `handle` in `teamKey`. */
export function rememberAgentPopoverView(
  teamKey: string,
  handle: string,
  view: AgentPopoverView,
): void {
  const key = agentKey(teamKey, handle);
  const all = readAll();
  delete all[key];
  all[key] = view;
  const keys = Object.keys(all);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_KEPT))) delete all[old];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // No storage: the choice holds while the popover is open, and chat next time.
  }
}

/** Forgets every agent's view (tests). */
export function resetAgentPopoverViews(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // No storage: nothing kept.
  }
}
