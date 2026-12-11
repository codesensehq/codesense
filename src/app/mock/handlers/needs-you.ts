// SPDX-License-Identifier: MIT
import type { HubSnapshot } from "@/features/dashboard/lib/live-hub";
import { SAMPLE_DAY } from "../sample-day";
import type { SampleDay } from "../sample-day";
import type { MockEventBus } from "../mock-events";
import type { HandlerRegistry } from "../mock-router";

/** One row of the `needsYou` topic, as the host publishes it. */
export type NeedsYouRow = {
  id: string;
  kind: "question" | "permission" | "merge" | "capped" | "failed" | "attention" | "blocked";
  session: string;
  org: string | null;
  team: string | null;
  workItem: string | null;
  question?: string;
  messageId?: number;
};

// The merge-card rule as `live_hub/needs_you.rs` `card_kind` and the Foreman story view's
// `kindOf` apply it; all three read `tests/fixtures/merge-card-cases.json`.
const PR_LINK =
  /https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+\/pull\/(\d+)|(?:^|[^\w./-])[\w.-]+\/[\w.-]+#(\d+)/;
const MERGE_VERB =
  /`merge`|\breply\s+[*"“`]*merge\b|\bmerge[`*"”]*\s+(?:or|\/)\s+[`*"“]*send back/i;
const SEND_BACK = /\bsend back\b/i;

/** Whether a card offers a PR to merge or send back, else asks a question. */
export function cardKind(card: { summary?: string | null; text: string }): "merge" | "question" {
  const words = `${card.summary ?? ""}\n${card.text}`;
  return PR_LINK.test(words) && MERGE_VERB.test(words) && SEND_BACK.test(words)
    ? "merge"
    : "question";
}

/** A question card's text: its summary, else its first non-blank line, on one line. */
function questionText(card: { summary?: string | null; text: string }): string {
  const raw = card.summary?.trim() || card.text.split("\n").find((line) => line.trim()) || "";
  const line = raw
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Counted in code points, as Rust counts chars, so an emoji is one and never split.
  const chars = Array.from(line);
  return chars.length > 200 ? `${chars.slice(0, 199).join("")}…` : line;
}

const AGENT_KINDS: Record<string, NeedsYouRow["kind"]> = {
  question: "question",
  permission: "permission",
  failed: "failed",
  crashed: "failed",
  attention: "attention",
  startup: "attention",
  blocked: "blocked",
};

/** The day's needs-you set as topic rows, derived from its agents and Inbox as the host derives
 *  it: a card is placed by the team whose Inbox holds it, an agent's item by its own team. An
 *  ended agent stays only while it is marked failed or crashed, and asks nothing else. */
function needsYouRows(day: SampleDay = SAMPLE_DAY): NeedsYouRow[] {
  const agents = new Map(day.agents.map((agent) => [agent.session, agent]));
  const rows: NeedsYouRow[] = [];
  for (const card of day.inbox) {
    if (card.to !== "human" || card.kind !== "needs-you" || card.read) continue;
    const kind = cardKind(card);
    rows.push({
      id: `inbox:${card.org}/${card.team}/${card.messageId}`,
      kind,
      session: card.from,
      org: card.org,
      team: card.team,
      workItem: agents.get(card.from)?.workItem ?? null,
      ...(kind === "question" ? { question: questionText(card) } : {}),
      messageId: card.messageId,
    });
  }
  for (const agent of day.agents) {
    const ended = agent.state === "ended";
    const place = { session: agent.session, org: agent.org, team: agent.team };
    const kind = AGENT_KINDS[agent.signals.needsYouKind ?? ""];
    if (ended && kind !== "failed") continue;
    if (kind)
      rows.push({
        id: `agent:${agent.session}:${kind}`,
        kind,
        ...place,
        workItem: agent.workItem,
        ...(kind === "question" && agent.signals.question
          ? { question: agent.signals.question }
          : {}),
      });
    if (agent.capped && !ended)
      rows.push({
        id: `agent:${agent.session}:capped`,
        kind: "capped",
        ...place,
        workItem: agent.workItem,
      });
  }
  return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Whether a view key admits a row: `all` admits every row, `team:<org>/<team>` its own. */
function admits(viewKey: string, row: NeedsYouRow): boolean {
  if (viewKey === "all") return true;
  return row.org !== null && row.team !== null && viewKey === `team:${row.org}/${row.team}`;
}

/** The mock backend's `needsYou` topic, served from the 14:02 sample day or another `day`, plus
 *  the `world`'s own agents' items (the team world's ask and approval). With `events`,
 *  `window.__mockNeedsYou` puts and removes rows of the topic's `all` view and the row's team view,
 *  as the host's hooks would, for the e2e worlds. */
export function needsYouHandlers(
  fallback: HandlerRegistry,
  day: SampleDay = SAMPLE_DAY,
  events?: MockEventBus,
  world: readonly NeedsYouRow[] = [],
): HandlerRegistry {
  const added = new Map<string, NeedsYouRow>();
  const removed = new Set<string>();
  const revs: Record<string, number> = {};
  const revOf = (viewKey: string) => revs[viewKey] ?? 1;
  const rowsOf = () => [
    ...[...needsYouRows(day), ...world].filter((row) => !added.has(row.id) && !removed.has(row.id)),
    ...added.values(),
  ];
  if (events && typeof window !== "undefined") {
    // The `all` view, and the row's own team view, as the host updates every view that admits it.
    const send = (row: NeedsYouRow, upserts: NeedsYouRow[], removes: string[]) => {
      const views = ["all", ...(row.org && row.team ? [`team:${row.org}/${row.team}`] : [])];
      for (const viewKey of views)
        events.emit("codesense:delta", {
          topic: "needsYou",
          viewKey,
          rev: (revs[viewKey] = revOf(viewKey) + 1),
          upserts,
          removes,
        });
    };
    Object.assign(window, {
      __mockNeedsYou: {
        put: (row: NeedsYouRow) => {
          removed.delete(row.id);
          added.set(row.id, row);
          send(row, [row], []);
        },
        remove: (id: string) => {
          const row = rowsOf().find((r) => r.id === id);
          added.delete(id);
          removed.add(id);
          if (row) send(row, [], [id]);
        },
      },
    });
  }
  return {
    live_hub_subscribe: (args) => {
      if (args.topic !== "needsYou") return fallback.live_hub_subscribe(args);
      const viewKey = String(args.viewKey);
      const snapshot: HubSnapshot = {
        topic: "needsYou",
        viewKey,
        rev: revOf(viewKey),
        snapshot: rowsOf().filter((row) => admits(viewKey, row)),
      };
      return snapshot;
    },
    // The Inbox count's read: the day's unread needs-you cards to the person in one of its teams.
    // A team the day does not hold reads as the world around it answers.
    agent_read_needs_you_count: (args) => {
      const { org, team } = (args.team ?? {}) as { org?: string; team?: string };
      if (!day.teams.some((t) => t.org === org && t.team === team))
        return fallback.agent_read_needs_you_count(args);
      const cards = needsYouRows(day).filter(
        (row) => row.id.startsWith("inbox:") && row.org === org && row.team === team,
      );
      return { count: cards.length };
    },
  };
}
