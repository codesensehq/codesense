// SPDX-License-Identifier: MIT
/**
 * What a story page's small forms show, read from its markdown: the title and stage from the
 * front matter (the title falls back to the first heading), the Purpose section, and the next
 * step, which is the first unticked task under `## Tasks / Subtasks` without its AC list, and
 * every task there with its tick and depth.
 */

export interface StorySummary {
  title: string | null;
  stage: string | null;
  purpose: string | null;
  nextStep: string | null;
  tasks: StoryTask[];
}

/** A task line under `## Tasks / Subtasks`, its AC list dropped; depth 0 is a top-level task. */
export interface StoryTask {
  text: string;
  done: boolean;
  depth: number;
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function storySummary(text: string): StorySummary {
  const front = FRONT_MATTER.exec(text);
  const fields = front ? frontFields(front[1]) : new Map<string, string>();
  const body = stripComments(front ? text.slice(front[0].length) : text);
  const heading = /^#\s+(.+)$/m.exec(body)?.[1].trim() ?? null;
  return {
    title: fields.get("title") || heading,
    stage: fields.get("status") || null,
    purpose: paragraphs(section(body, "Purpose")),
    nextStep: nextStepOf(section(body, "Tasks / Subtasks")),
    tasks: tasksOf(section(body, "Tasks / Subtasks")),
  };
}

/**
 * The text without HTML comments: each `<!--` … `-->` span goes, and an unclosed `<!--` takes the
 * rest of the text with it. Passes repeat until none is left, since dropping a span can join the
 * text around it into a new `<!--`.
 */
export function stripComments(text: string): string {
  let rest = text;
  while (rest.includes("<!--")) {
    let out = "";
    let from = 0;
    for (;;) {
      const open = rest.indexOf("<!--", from);
      if (open < 0) {
        out += rest.slice(from);
        break;
      }
      out += rest.slice(from, open);
      const close = rest.indexOf("-->", open + 4);
      if (close < 0) break;
      from = close + 3;
    }
    rest = out;
  }
  return rest;
}

function frontFields(yaml: string) {
  const fields = new Map<string, string>();
  for (const line of yaml.split(/\r?\n/)) {
    const m = /^([\w-]+):\s*(.*)$/.exec(line);
    if (m) fields.set(m[1], m[2].trim().replace(/^(["'])(.*)\1$/, "$2"));
  }
  return fields;
}

/** The text under the `## name` heading, up to the next heading of that level or higher. */
function section(body: string, name: string): string | null {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${name}`);
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && /^#{1,2}\s/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/** Each blank-line block as one line, blocks a blank line apart. */
function paragraphs(text: string | null): string | null {
  if (text === null) return null;
  const blocks = text
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean);
  return blocks.length ? blocks.join("\n\n") : null;
}

const withoutAcs = (text: string) => text.replace(/\s*\(AC:[^)]*\)\s*$/, "").trim();

function nextStepOf(tasks: string | null): string | null {
  if (tasks === null) return null;
  const open = /^\s*[-*]\s+\[ \]\s+(.+)$/m.exec(tasks)?.[1];
  return open ? withoutAcs(open) : null;
}

function tasksOf(tasks: string | null): StoryTask[] {
  if (tasks === null) return [];
  const out: StoryTask[] = [];
  const indents: number[] = [];
  for (const line of tasks.split("\n")) {
    const m = /^(\s*)[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (!m) continue;
    const indent = m[1].length;
    while (indents.length && indents[indents.length - 1] >= indent) indents.pop();
    out.push({ text: withoutAcs(m[3]), done: m[2] !== " ", depth: indents.length });
    indents.push(indent);
  }
  return out;
}
