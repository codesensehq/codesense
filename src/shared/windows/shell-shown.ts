// SPDX-License-Identifier: MIT
/** What the shell window shows, for its keys: the shell sets it as it settles, and the shell's
 *  runners and gate read it. This module imports nothing, so the registry's runners can use it. */
export type ShellShown = "home" | "group" | null;

let shown: ShellShown = null;

export function setShellShown(next: ShellShown): void {
  shown = next;
}

export function shellShown(): ShellShown {
  return shown;
}
