// SPDX-License-Identifier: MIT
/**
 * The one team-folder rule for a team rename, shared with Rust
 * (`windows::item_key::rewrite_team_segment`) and pinned by `fixtures/team-rekey.json`.
 *
 * - A content path: the first `{sep}old{sep}` followed by `content`, `install`, `repos` or
 *   `libraries` and then a separator or the end becomes `{sep}new{sep}`, either separator,
 *   written back as matched.
 * - A tile id that starts with `agent:old/` or `doc:old/` has that team segment rewritten.
 *
 * Anything else (a source-repo path, a `virtual://` id, `old-2`) comes back unchanged.
 */

const TILE_PREFIXES = ["agent:", "doc:"] as const;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function rewriteTeamSegment(path: string, oldName: string, newName: string): string {
  if (!oldName) return path;
  for (const prefix of TILE_PREFIXES) {
    if (path.startsWith(`${prefix}${oldName}/`)) {
      return `${prefix}${newName}${path.slice(prefix.length + oldName.length)}`;
    }
  }
  const segment = new RegExp(
    `([\\\\/])${escapeRegExp(oldName)}([\\\\/])(content|install|repos|libraries)([\\\\/]|$)`,
  );
  return path.replace(segment, (_, a: string, b: string, c: string, d: string) => {
    return `${a}${newName}${b}${c}${d}`;
  });
}
