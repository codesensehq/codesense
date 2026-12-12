// SPDX-License-Identifier: MIT
/**
 * The one team-folder rule for a team rename, shared with Rust
 * (`windows::item_key::rewrite_team_segment`) and pinned by `fixtures/team-rekey.json`.
 *
 * - A content path: the first `{sep}old{sep}` followed by `content`, `install`, `repos` or
 *   `libraries` and then a separator or the end becomes `{sep}new{sep}`, either separator,
 *   written back as matched.
 * - A tile id that starts with `agent:old/` or `doc:old/`, or names its org first
 *   (`agent:<org>:old/`, `doc:<org>:old/`, the org never holding `:`), has that team segment
 *   rewritten.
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
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (rest.startsWith(`${oldName}/`)) {
      return `${prefix}${newName}${rest.slice(oldName.length)}`;
    }
    const colon = rest.indexOf(":");
    if (colon > 0 && rest.startsWith(`${oldName}/`, colon + 1)) {
      return `${prefix}${rest.slice(0, colon + 1)}${newName}${rest.slice(colon + 1 + oldName.length)}`;
    }
  }
  const segment = new RegExp(
    `([\\\\/])${escapeRegExp(oldName)}([\\\\/])(content|install|repos|libraries)([\\\\/]|$)`,
  );
  return path.replace(segment, (_, a: string, b: string, c: string, d: string) => {
    return `${a}${newName}${b}${c}${d}`;
  });
}
