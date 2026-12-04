// SPDX-License-Identifier: MIT
import type { SavedNamedWorkspace } from "@/shared/stores/named-workspaces";

import type { HandlerRegistry } from "../mock-router";
import { keptInSession } from "../session-kept";

/**
 * The saved named workspaces (`named-workspaces.json` in the app), as its three commands serve
 * them: a list kept for the page's life, or through a reload with `?persist=session`.
 */
export function namedWorkspaceHandlers(search: string): HandlerRegistry {
  const kept = keptInSession<SavedNamedWorkspace[]>(search, "named-workspaces");
  const records = new Map<string, SavedNamedWorkspace>(
    (kept?.read() ?? []).map((record) => [record.id, record]),
  );
  const save = () => kept?.write([...records.values()]);
  return {
    named_workspaces_list: () => [...records.values()],
    named_workspaces_put: (args) => {
      const record = args.record as SavedNamedWorkspace;
      records.set(record.id, record);
      save();
      return undefined;
    },
    named_workspaces_delete: (args) => {
      records.delete(String(args.id));
      save();
      return undefined;
    },
  };
}
