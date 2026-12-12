// SPDX-License-Identifier: MIT
/**
 * The saved named workspaces in the app's `named-workspaces.json`, behind three Tauri commands.
 * The named-workspaces slice installs this as its persistence backend at start.
 */
import { invoke } from "@tauri-apps/api/core";

import type {
  NamedWorkspacesPersistence,
  SavedNamedWorkspace,
} from "@/shared/stores/named-workspaces";

export const tauriNamedWorkspaces: NamedWorkspacesPersistence = {
  list: () => invoke<SavedNamedWorkspace[]>("named_workspaces_list"),
  put: (record) => invoke<void>("named_workspaces_put", { record }),
  delete: (id) => invoke<void>("named_workspaces_delete", { id }),
};
