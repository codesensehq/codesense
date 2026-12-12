// SPDX-License-Identifier: MIT
/** The old groups' shape, rail keys and checks: what the saved state still holds of the flat
 *  workspace groups and the tile layouts, until each is migrated into named workspaces. */

export interface WorkspaceGroup {
  id: string;
  name: string;
  workspaceIds: string[];
}
/** The rail key layouts were saved under for an old custom group. */
export const customRailKey = (id: string) => ` group:${id}`;

export function validateGroupName(
  groups: readonly WorkspaceGroup[],
  name: string,
  id?: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Type a name, or press Esc to cancel.";
  if (Array.from(trimmed).length > 80) return "Keep the name under 80 characters.";
  const duplicate = groups.find(
    (g) => g.id !== id && g.name.toLowerCase() === trimmed.toLowerCase(),
  );
  return duplicate ? `There's already a group called "${duplicate.name}".` : null;
}

/** Keep closed workspace ids: reopening the same story restores its membership. */
export function sanitizeWorkspaceGroups(value: unknown): Record<string, WorkspaceGroup[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([team, entries]) => {
      const groups: WorkspaceGroup[] = [];
      const members = new Set<string>();
      if (Array.isArray(entries))
        for (const entry of entries) {
          if (
            !entry ||
            typeof entry.id !== "string" ||
            !entry.id.trim() ||
            typeof entry.name !== "string" ||
            !Array.isArray(entry.workspaceIds) ||
            groups.some((g) => g.id === entry.id) ||
            validateGroupName(groups, entry.name)
          )
            continue;
          const workspaceIds = entry.workspaceIds.filter((id: unknown): id is string => {
            if (typeof id !== "string" || !id || id.startsWith("root:") || members.has(id))
              return false;
            members.add(id);
            return true;
          });
          groups.push({ id: entry.id, name: entry.name.trim(), workspaceIds });
        }
      return [team, groups];
    }),
  );
}
