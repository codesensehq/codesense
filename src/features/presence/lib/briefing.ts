// SPDX-License-Identifier: MIT
/**
 * The "catch me up" briefing for an agent that needs the person: what was asked, where the work
 * is, what happened last, and the decision with the agent's recommendation. Pure: it joins what
 * the agent supplied in its `ask_user` (summary, options with consequences, recommendation,
 * evidence) with what CodeSense already knows (the original ask, `signal_progress`, its helpers,
 * its presence log).
 *
 * A part nobody gave is null or empty, never invented; a surface shows it as "not given".
 */
import type { AskUserRequest } from "@/shared/lib/managed-session";
import type { SessionProgress } from "@/tauri/commands";
import type { AgentPresence, PresenceStep } from "./presence-model";
import type { PresenceItem } from "./presence-item";

/** How many of the agent's last steps the recap replays. */
export const RECAP_STEPS = 10;
/** How many of the agent's last steps the briefing lists as "what happened last". */
export const LAST_EVENTS = 2;

export interface BriefingOption {
  label: string;
  consequence: string | null;
  next: string | null;
  recommended: boolean;
}

export interface Briefing {
  session: string;
  persona: PresenceItem["persona"];
  agent: PresenceItem["agent"];
  /** The agent's one line, else its task. */
  summary: string | null;
  /** The original ask: what the agent was asked to do, when, and the message it came in. */
  ask: { quote: string | null; atMs: number | null; messageId: number | null };
  /** Where the work is: its phase and step N of M, and its helpers rolled up. */
  steps: {
    phase: SessionProgress["phase"] | null;
    step: { n: number; of: number } | null;
    note: string | null;
    helpers: { session: string; name: string; state: PresenceItem["state"] }[];
  };
  events: PresenceStep[];
  /** The open question, when the agent asked one; null for a wait with no question. */
  decision: {
    question: string;
    options: BriefingOption[];
    recommendation: { option: string; why: string } | null;
    category: string | null;
    stakes: string | null;
  } | null;
  evidence: NonNullable<AskUserRequest["evidence"]>;
  recap: PresenceStep[];
  waiting: PresenceItem["waiting"];
}

export function buildBriefing(input: {
  item: PresenceItem;
  presence: AgentPresence | null;
  ask: AskUserRequest | null;
  progress?: SessionProgress | null;
  started?: { text: string | null; atMs: number | null };
  helpers?: readonly PresenceItem[];
}): Briefing {
  const { item, presence, ask, progress } = input;
  const log = presence?.log ?? [];
  const details = new Map((ask?.optionDetails ?? []).map((d) => [d.label, d]));
  const recommended = ask?.recommendation?.option ?? null;
  return {
    session: item.session,
    persona: item.persona,
    agent: item.agent,
    summary: ask?.summary?.trim() || item.context.task,
    ask: {
      quote: input.started?.text?.trim() || null,
      atMs: input.started?.atMs ?? null,
      messageId: item.context.askedBy.messageId,
    },
    steps: {
      phase: progress?.phase ?? null,
      step: item.context.step,
      note: progress?.note?.trim() || null,
      helpers: (input.helpers ?? []).map((h) => ({
        session: h.session,
        name: h.persona.name,
        state: h.state,
      })),
    },
    events: log.slice(-LAST_EVENTS),
    decision: ask
      ? {
          question: ask.question,
          options: (ask.options ?? []).map((label) => ({
            label,
            consequence: details.get(label)?.consequence ?? null,
            next: details.get(label)?.next ?? null,
            recommended: label === recommended,
          })),
          recommendation: ask.recommendation ?? null,
          category: ask.category ?? null,
          stakes: ask.stakes ?? null,
        }
      : null,
    evidence: ask?.evidence ?? [],
    recap: log.slice(-RECAP_STEPS),
    waiting: item.waiting,
  };
}
