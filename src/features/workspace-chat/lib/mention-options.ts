// SPDX-License-Identifier: MIT

/** One name the `@` list offers. */
export interface MentionOption {
  kind: "role" | "session";
  /** What the list shows. */
  label: string;
  /** What choosing it writes after the `@`. */
  insert: string;
  /** A line under the label. */
  detail?: string;
}

export interface MentionSources {
  roles: ReadonlyArray<{ id: string; name: string }>;
  sessions: ReadonlyArray<{ handle: string; name: string }>;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The names an `@` offers: the repo's roles first, then the sessions. A session whose name a
 * role answers to shows as "name (session)" and writes `@session:name`, so choosing it never
 * reaches the role.
 */
export function mentionOptions(query: string, sources: MentionSources): MentionOption[] {
  const q = query.trim().toLowerCase();
  const roles: MentionOption[] = sources.roles.map((r) => ({
    kind: "role",
    label: r.name,
    insert: r.name,
    detail: "role",
  }));
  const sessions: MentionOption[] = sources.sessions.map((s) => {
    const clash = sources.roles.some((r) => same(r.id, s.name) || same(r.name, s.name));
    return {
      kind: "session",
      label: clash ? `${s.name} (session)` : s.name,
      insert: clash ? `session:${s.name}` : s.name,
      detail: "session",
    };
  });
  return [...roles, ...sessions].filter(
    (o) => q === "" || o.label.toLowerCase().includes(q) || o.insert.toLowerCase().includes(q),
  );
}

/**
 * The `@` word being typed at `caret`: where it starts and what follows the `@`. An `@` inside
 * a word (an address) is not a mention.
 */
export function activeMention(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.includes("\n")) return null;
  return { start: at, query };
}

/** `text` with the `@word` being typed replaced by the chosen option. */
export function applyMention(
  text: string,
  caret: number,
  start: number,
  option: MentionOption,
): { text: string; caret: number } {
  const inserted = `@${option.insert} `;
  return {
    text: text.slice(0, start) + inserted + text.slice(caret),
    caret: start + inserted.length,
  };
}
