// SPDX-License-Identifier: MIT
/**
 * `workspace_list`'s filters over the saved workspaces: open or closed, the children of a parent
 * (`""` for the top level), a name search, and pages (`limit`, then `cursor` from the last page's
 * `nextCursor`). Pure, so it is tested alone and stays fast at hundreds of workspaces: one pass,
 * no sort beyond the store's own order.
 */
export interface WorkspaceListFilter {
  open?: boolean;
  /** A workspace id or name (any case): only its direct children. `""`: only the top level. */
  parent?: string;
  /** Matches anywhere in the name, ignoring case. */
  query?: string;
  /** The most rows a page holds. */
  limit?: number;
  /** A page's `nextCursor`: the rows after it. One no longer listed (its workspace was deleted)
   *  is refused, so a caller paging never starts over from the first page. */
  cursor?: string;
}

export interface WorkspaceListPage<T> {
  workspaces: T[];
  /** Pass it as `cursor` for the next page; absent on the last one. */
  nextCursor?: string;
}

/** Whether `args` asks for any filter: none keeps `workspace_list`'s reply as it always was. */
export function isFiltered(filter: WorkspaceListFilter): boolean {
  return Object.values(filter).some((v) => v !== undefined);
}

/** `rows` under `filter`, in order. `parentOf` gives a workspace's parent id, if it has one. */
export function filterWorkspaceRows<T extends { id: string; name: string; open: boolean }>(
  rows: readonly T[],
  filter: WorkspaceListFilter,
  parentOf: (id: string) => string | undefined,
): WorkspaceListPage<T> {
  const query = filter.query?.trim().toLowerCase();
  const named = filter.parent?.toLowerCase();
  const parent =
    filter.parent === undefined || filter.parent === ""
      ? filter.parent
      : (rows.find((r) => r.id === filter.parent || r.name.toLowerCase() === named)?.id ??
        filter.parent);
  const after = filter.cursor ? rows.findIndex((r) => r.id === filter.cursor) : -1;
  if (filter.cursor && after < 0) {
    throw new Error(
      `cursor ${filter.cursor} is no longer listed (its workspace was deleted): list again without a cursor`,
    );
  }
  const start = after + 1;
  const limit = filter.limit ?? Number.POSITIVE_INFINITY;
  const out: T[] = [];
  for (let i = start; i < rows.length; i += 1) {
    const row = rows[i];
    if (filter.open !== undefined && row.open !== filter.open) continue;
    if (parent !== undefined && (parentOf(row.id) ?? "") !== parent) continue;
    if (query && !row.name.toLowerCase().includes(query)) continue;
    if (out.length === limit) return { workspaces: out, nextCursor: out[out.length - 1].id };
    out.push(row);
  }
  return { workspaces: out };
}
