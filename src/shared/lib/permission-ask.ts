// SPDX-License-Identifier: MIT
/**
 * A permission ask as the hook route carries it on `terminal-status-update` (`PermissionAsk` in
 * the pty core's `agent_cli::permission`): the tool, a bounded preview a person reads before
 * allowing it, and the runtime's own choices. It is held in memory with the agent's state and
 * shown only on this Mac.
 *
 * The keys a choice writes to the agent's PTY are the app's own ({@link CHOICE_KEYS}), never the
 * event's: a choice the table doesn't know, or whose carried keys differ from it, is dropped.
 */

/** What typing each choice in Claude Code's prompt sends: a digit picks its option at once, and
 *  Esc is the prompt's own cancel (`permission-menu.json`, the pty core's `permission_ask`). */
const CHOICE_KEYS: Readonly<Record<string, string>> = {
  "allow-once": "1",
  "allow-suggested": "2",
  deny: "\u001b",
};

export interface PermissionAskChoice {
  id: string;
  label: string;
  /** What typing this choice in the CLI sends, from the app's own table. */
  keys: string;
}

interface PermissionAskPreview {
  kind: "diff" | "command" | "none";
  text: string;
  /** The text was cut to the carried bound, on a line boundary. */
  cut: boolean;
  /** The file a diff changes, whole. */
  path?: string;
  /** How many lines the whole preview has, before any cut. */
  lines: number;
  /** The change writes the whole file: a diff of only `+` lines may replace one that exists. */
  whole_file?: true;
  /** The edit replaces every match of its old text, not one. */
  replace_all?: true;
  /** With `replace_all`: how many matches its file holds now, when it could be read. */
  matches?: number;
}

export interface PermissionAsk {
  /** The runtime that asks (`"claude"`). */
  runtime: string;
  tool: string;
  preview: PermissionAskPreview;
  choices: PermissionAskChoice[];
  /** When the ask arrived, in ms since the epoch. */
  at_ms: number;
}

const PREVIEW_KINDS = new Set(["diff", "command", "none"]);

const isString = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** The carried ask, or null for anything off-shape. Its text is kept as text, never markup. */
export function asPermissionAsk(raw: unknown): PermissionAsk | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const p = r.preview as Record<string, unknown> | null | undefined;
  if (
    !isString(r.runtime) ||
    !isString(r.tool) ||
    typeof r.at_ms !== "number" ||
    !Array.isArray(r.choices) ||
    p === null ||
    typeof p !== "object" ||
    !PREVIEW_KINDS.has(p.kind as string) ||
    !isString(p.text) ||
    typeof p.cut !== "boolean" ||
    typeof p.lines !== "number" ||
    (p.path !== undefined && !isString(p.path))
  ) {
    return null;
  }
  const choices: PermissionAskChoice[] = [];
  for (const c of r.choices as unknown[]) {
    const choice = c as Record<string, unknown> | null;
    if (!choice || !isString(choice.id) || !isString(choice.label) || !isString(choice.keys))
      return null;
    const keys = Object.hasOwn(CHOICE_KEYS, choice.id) ? CHOICE_KEYS[choice.id] : undefined;
    if (keys !== undefined && keys === choice.keys) {
      choices.push({ id: choice.id, label: choice.label, keys });
    }
  }
  return {
    runtime: r.runtime,
    tool: r.tool,
    preview: {
      kind: p.kind as PermissionAskPreview["kind"],
      text: p.text,
      cut: p.cut,
      ...(isString(p.path) ? { path: p.path } : {}),
      lines: p.lines,
      ...(p.whole_file === true ? { whole_file: true as const } : {}),
      ...(p.replace_all === true ? { replace_all: true as const } : {}),
      ...(p.replace_all === true && isCount(p.matches) ? { matches: p.matches } : {}),
    },
    choices,
    at_ms: r.at_ms,
  };
}

/** Another agent's answer to an ask, as the status event of the hook that cleared it reports. */
export interface AgentAnswer {
  /** The answering agent's handle. */
  by: string;
  choiceLabel: string;
  /** When it answered (ms); the card shows when the hook cleared the ask, a moment later. */
  atMs: number;
  /** When the ask it answered arrived (ms): the ask's `at_ms`. */
  askAtMs: number;
}

/** The agent's answer, or null for anything off-shape. Its text is kept as text. */
export function asAgentAnswer(raw: unknown): AgentAnswer | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    !isString(r.by) ||
    !isString(r.choiceLabel) ||
    typeof r.atMs !== "number" ||
    typeof r.askAtMs !== "number"
  ) {
    return null;
  }
  return { by: r.by, choiceLabel: r.choiceLabel, atMs: r.atMs, askAtMs: r.askAtMs };
}
