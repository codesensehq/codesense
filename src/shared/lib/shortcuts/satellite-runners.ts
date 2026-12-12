// SPDX-License-Identifier: MIT
/** The `satellite` runners the built-ins share. This module imports only leaf modules at run time,
 *  so the window modules whose actions the registry lists can use it without an import cycle. */
import { toast } from "sonner";

import { closeCurrentWindow } from "@/shared/lib/current-window";
import { backForwardStepTabs } from "@/shared/lib/focus-utils";
import { shellShown } from "@/shared/windows/shell-shown";

import type { SatelliteRunContext } from "./registry";

/** The runner of a key that needs `main`'s workspace: a `tab` or empty satellite shows none, so
 *  it forwards; any kind it does not name does nothing, so a kind added later never runs the key
 *  on `main`'s workspace until its story writes that branch. */
export function forwardFromTabOrEmpty({ kind }: SatelliteRunContext): "done" | "forward" {
  return kind === "tab" || kind === "empty" ? "forward" : "done";
}

/** The runner of a key that acts on the window it is pressed in: it runs `fn` there, in any
 *  window kind, and never forwards. */
export function runsHere(fn: () => void): () => "done" {
  return () => {
    fn();
    return "done";
  };
}

/** The runner of a key that acts on a workspace or group window's own tiles and strip: a shell
 *  window runs `run` in itself, a `tab` or empty satellite forwards it. */
export function shellRunsHere(ctx: SatelliteRunContext, run: () => void): "done" | "forward" {
  if (ctx.kind !== "shell") return forwardFromTabOrEmpty(ctx);
  run();
  return "done";
}

/** Back and Forward: a shell window with keyboard focus in one of its tiles steps that tile's tabs
 *  (`run`) in itself; anywhere else they are `main`'s team and workspace history, so they forward. */
export function stepTabsInShellTile(ctx: SatelliteRunContext, run: () => void): "done" | "forward" {
  if (ctx.kind !== "shell" || !backForwardStepTabs()) return "forward";
  run();
  return "done";
}

/** ⇧⌘W: a shell window moves into the main window, which closes it. */
export function closeWorkspaceInShell(ctx: SatelliteRunContext): "done" | "forward" {
  if (ctx.kind !== "shell") return forwardFromTabOrEmpty(ctx);
  void closeCurrentWindow().catch(() => {});
  return "done";
}

/** ⌘⇧⌫: a shell window ends the workspace it shows, with `main`'s own prompt (`run` is the
 *  action's, which calls `endWorkspace`); a group has no sessions to end. */
export function endWorkspaceInShell(ctx: SatelliteRunContext, run: () => void): "done" | "forward" {
  if (ctx.kind !== "shell") return forwardFromTabOrEmpty(ctx);
  if (shellShown() === "group") toast.error("A group has no sessions to end");
  else run();
  return "done";
}
