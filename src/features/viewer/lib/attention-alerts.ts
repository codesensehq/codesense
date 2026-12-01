// SPDX-License-Identifier: MIT
import type { AgentSessionRow } from "@/tauri/commands";
import type { NeedsYouKind } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import type { SessionNeedingYou } from "@/features/weft/hooks/use-sessions-needing-you";

/**
 * The pure half of the "needs you" alerts: which entries are new enough to
 * notify, and the words a notification says. Which
 * sessions need you is the shared needs-you list (`selectSessionsNeedingYou`) plus
 * the roster's agents with no tab; the controller (`attention-alerts-controller.ts`)
 * owns the timers, the focus rule and the OS calls.
 */

/** A needs-you message to the person in their Inbox. */
export interface MailAlert {
  kind: "mail";
  /** The message, named across teams (a message id is unique within its team). */
  id: string;
  /** The sender's name. */
  from: string;
  summary: string;
  /** Open this message's Inbox thread. */
  open: () => void;
  /** Open the Inbox (for several messages at once). */
  openInbox: () => void;
}

/** A terminal tab that needs you: a labelled row of the shared needs-you list. */
export type TerminalAlert = Pick<
  SessionNeedingYou,
  "sessionId" | "teamKey" | "workspaceId" | "tabId" | "hidden" | "kind" | "label" | "tabName"
> &
  Partial<Pick<SessionNeedingYou, "seen">> & {
    /** The question text, the crash's exit status, or the error's reason, when known. */
    detail?: string;
  };

/** An agent that needs you but has no tab in the terminal layout: one running on
 *  another machine that only the Agents pane lists, or one whose workspace is
 *  closed. Named, and opened, from its roster row. */
export interface AgentAlert {
  kind: NeedsYouKind;
  sessionId: string;
  /** The agent's name. */
  label: string;
  seen?: boolean;
  detail?: string;
  agent: AgentSessionRow;
}

/** A session that needs you, with a tab or without one. */
export type NeedsYouAlert = TerminalAlert | AgentAlert;

export type AlertItem = NeedsYouAlert | MailAlert;

/** Identity of one state entry: the same session re-entering a state (or entering
 *  a different one) is a new entry. A session that needs you has the same entry
 *  whether it is listed by its tab or its roster row. */
export function entryKey(item: AlertItem): string {
  if (item.kind === "mail") return `mail:${item.id}`;
  return `${item.sessionId}:${item.kind}`;
}

export interface AlertGate {
  /** The user's "notify when an agent needs you" setting. */
  enabled: boolean;
  /** Entries notified too recently to notify again (a flapping tab). */
  recentlyNotified?: ReadonlySet<string>;
}

/**
 * Which entries are new. `known` holds the entries already accounted for
 * (notified, or absorbed because the window was focused, notifications were off
 * or the entry notified too recently). Whether a fresh entry becomes an OS
 * notification is the controller's call (it knows the focus and the rule). Returns the entries that should
 * notify now and the next `known` set, rebuilt from the current items so an
 * entry that resolves is forgotten and a later re-entry is considered again.
 */
export function planAlerts<T extends AlertItem>(
  known: ReadonlySet<string>,
  items: readonly T[],
  gate: AlertGate,
): { fresh: T[]; known: Set<string> } {
  const next = new Set<string>();
  const fresh: T[] = [];
  for (const item of items) {
    const key = entryKey(item);
    next.add(key);
    if (known.has(key)) continue;
    if (!gate.enabled || gate.recentlyNotified?.has(key)) continue;
    fresh.push(item);
  }
  return { fresh, known: next };
}

const STATE_WORDS: Record<NeedsYouKind, string> = {
  permission: "needs your permission",
  question: "has a question for you",
  blocked: "is blocked",
  crashed: "crashed",
  failed: "hit an error",
  attention: "needs your attention",
  startup: "is waiting on a startup screen",
};

const MAX_QUESTION = 80;
const MAX_SUMMARY = 80;
const MAX_SUMMARY_LINES = 3;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Where: "SW-1 · Tab 2" for a tab, the agent's name for one without. */
function placeOf(item: NeedsYouAlert): string {
  const tabName = "tabName" in item ? item.tabName : undefined;
  return tabName ? `${item.label} · ${tabName}` : item.label;
}

/** One line naming where and what: "SW-1 · Tab 2 needs your permission". */
export function alertLine(item: AlertItem): string {
  if (item.kind === "mail") return `${item.from}: ${clip(item.summary, MAX_SUMMARY)}`;
  return `${placeOf(item)} ${STATE_WORDS[item.kind]}`;
}

function needCount(n: number, agentsOnly: boolean): string {
  const noun = agentsOnly ? "agent" : "item";
  return n === 1 ? `1 ${noun} needs you` : `${n} ${noun}s need you`;
}

/**
 * The notification for a batch of new entries: one entry gets its own message
 * (where, and the state in words); several collapse into one summary.
 */
export function composeNotification(batch: readonly AlertItem[]): { title: string; body: string } {
  if (batch.length === 1) {
    const item = batch[0];
    if (item.kind === "mail") return { title: item.from, body: item.summary };
    const title = alertLine(item);
    if (item.kind === "question" && item.detail) {
      return { title, body: `“${clip(item.detail, MAX_QUESTION)}”` };
    }
    if (item.kind === "crashed") {
      return {
        title,
        body: item.detail ? `The agent crashed (${item.detail}).` : "The agent crashed.",
      };
    }
    if (item.kind === "failed") {
      return {
        title,
        body: item.detail
          ? `The agent stopped on an error: ${clip(item.detail, MAX_QUESTION)}`
          : "The agent stopped on an error.",
      };
    }
    if (item.kind === "attention") {
      return {
        title,
        body: item.detail
          ? clip(item.detail, MAX_QUESTION)
          : "The agent stopped and asked for a look.",
      };
    }
    if (item.kind === "permission") {
      return { title, body: "The agent is waiting for you to approve a step." };
    }
    if (item.kind === "blocked") {
      return {
        title,
        body: item.detail ? `Blocked: ${clip(item.detail, MAX_SUMMARY)}` : "The agent is blocked.",
      };
    }
    return { title, body: "The agent is waiting for your answer." };
  }
  const lines = batch.slice(0, MAX_SUMMARY_LINES).map(alertLine);
  const more = batch.length - MAX_SUMMARY_LINES;
  if (more > 0) lines.push(`+${more} more`);
  const mail = batch.filter((i) => i.kind === "mail").length;
  return {
    title:
      mail === batch.length
        ? `${mail} messages need you`
        : needCount(batch.length, mail === 0),
    body: lines.join("\n"),
  };
}
