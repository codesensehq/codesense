// SPDX-License-Identifier: MIT
import type { WorkspaceChatMessage } from "@/tauri/commands";

/** Names listed in a fold's line before the rest read as "N more". */
const NAMES_SHOWN = 3;

const JOINED = /^Session (.+) joined\.$/;
const LEFT = /^Session (.+) left\.$/;

export type ChatItem<M> =
  | { kind: "row"; message: M; index: number }
  | { kind: "fold"; rows: M[]; summary: string };

type Rowlike = Pick<WorkspaceChatMessage, "kind" | "text">;

function membership(m: Rowlike): { name: string; joined: boolean } | null {
  if (m.kind !== "system") return null;
  const joined = JOINED.exec(m.text);
  if (joined) return { name: joined[1], joined: true };
  const left = LEFT.exec(m.text);
  return left ? { name: left[1], joined: false } : null;
}

/** "Scout, Quill and Ada" up to the cap, else "Scout, Quill and 3 more". */
function nameList(names: string[]): string {
  if (names.length === 1) return names[0];
  if (names.length <= NAMES_SHOWN) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const rest = names.length - (NAMES_SHOWN - 1);
  return `${names.slice(0, NAMES_SHOWN - 1).join(", ")} and ${rest} more`;
}

/** One line for a run of join and leave rows: "Scout, Quill and 3 more joined · Ada left". */
export function foldSummary(rows: readonly Rowlike[]): string {
  const joined: string[] = [];
  const left: string[] = [];
  for (const row of rows) {
    const m = membership(row);
    if (m) (m.joined ? joined : left).push(m.name);
  }
  return [
    joined.length > 0 ? `${nameList(joined)} joined` : "",
    left.length > 0 ? `${nameList(left)} left` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * `messages` with each run of two or more consecutive join/leave system rows folded into
 * one item. A chat message or any other system row (chat started, archived) ends the run;
 * a lone join or leave stays a row.
 */
export function foldSystemRuns<M extends Rowlike>(messages: readonly M[]): ChatItem<M>[] {
  const out: ChatItem<M>[] = [];
  let run: { message: M; index: number }[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const rows = run.map((r) => r.message);
      out.push({ kind: "fold", rows, summary: foldSummary(rows) });
    } else {
      for (const r of run) out.push({ kind: "row", ...r });
    }
    run = [];
  };
  messages.forEach((message, index) => {
    if (membership(message)) {
      run.push({ message, index });
      return;
    }
    flush();
    out.push({ kind: "row", message, index });
  });
  flush();
  return out;
}
