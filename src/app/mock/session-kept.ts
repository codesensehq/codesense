// SPDX-License-Identifier: MIT
/**
 * `?persist=session`: what the real app keeps on disk between launches, the mock keeps in
 * `sessionStorage` for the tab's life, so a page reload reads it back the way a launch does:
 * `app-state.json` (`load_app_state`), the layout group files (`group_read`), the saved named
 * workspaces (`named_workspaces_list`) and the terminal host's layout. Without the flag nothing is
 * kept, and a reload starts the world fresh, as every other mock spec expects.
 */

/** One kept value, read at boot and written on each change. */
export interface Kept<T> {
  read(): T | null;
  write(value: T): void;
}

export function keptInSession<T>(search: string, name: string): Kept<T> | null {
  if (new URLSearchParams(search).get("persist") !== "session") return null;
  const key = `codesense-mock:${name}`;
  return {
    read: () => {
      const raw = window.sessionStorage.getItem(key);
      return raw === null ? null : (JSON.parse(raw) as T);
    },
    write: (value) => window.sessionStorage.setItem(key, JSON.stringify(value)),
  };
}
