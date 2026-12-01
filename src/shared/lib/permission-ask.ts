// SPDX-License-Identifier: MIT
/**
 * A permission ask as the hook route carries it on `terminal-status-update` (`PermissionAsk` in
 * the pty core's `agent_cli::permission`): the tool, a bounded preview a person reads before
 * allowing it, and the runtime's own choices, each with the keys that answer it in its CLI. It is
 * held in memory with the agent's state and shown only on this Mac.
 */

export interface PermissionAskChoice {
  id: string;
  label: string;
  /** What typing this choice in the CLI sends. */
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
    choices.push({ id: choice.id, label: choice.label, keys: choice.keys });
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
    },
    choices,
    at_ms: r.at_ms,
  };
}
