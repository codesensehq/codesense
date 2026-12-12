// SPDX-License-Identifier: MIT
/**
 * The native menu's one listener, mounted by `App.tsx` and, through the boot inventory, by
 * `satellite-root.tsx`. The Rust side sends `menu:action` with `emit_to` to the one window it
 * picks (`src-tauri/src/windows/focus.rs`), and this registers on this window's own webview
 * handle, which hears only events aimed at its label, so one click runs once.
 *
 * `main` runs every action through `dispatchMenuAction`. A satellite follows one forward rule,
 * for a menu click, a key (`satellite-shortcuts.ts`) and a frame's forwarded chord alike: a
 * `focused` action's `satellite` runner acts in the satellite, and everything else (a `main`
 * action, a `focused` one with no runner or whose runner says `forward`, a panel toggle, an
 * unknown id) shows `main` and then runs there, once. `main` runs what it is forwarded and
 * never forwards.
 */
import { useEffect } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { dispatchMenuAction, isTwinOfLastRun } from "@/app/menu-action-dispatch";
import {
  currentWebviewWindow,
  currentWindowLabel,
  isMainWindow,
  MAIN_WINDOW_LABEL,
} from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import {
  findShortcutAction,
  type SatelliteRunContext,
  type ShortcutAction,
} from "@/shared/lib/shortcuts/registry";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { windowShowMain } from "@/tauri/commands";

import { sliceSource, type SliceView } from "./slice";

/** The event a native menu click arrives on. */
export const MENU_ACTION_EVENT = "menu:action";

/** Whether a satellite ran `action` itself (`done`) or hands it to `main` (`forward`): a
 *  `focused` action's runner decides, unless the action says it is not available here, and
 *  then nothing runs; a `main` action, or a `focused` one with no runner, forwards. */
export function satelliteVerdict(
  action: ShortcutAction,
  ctx: SatelliteRunContext,
): "done" | "forward" {
  if (action.windowScope !== "focused" || !action.satellite) return "forward";
  if (action.available && !action.available()) return "done";
  return action.satellite(ctx, action.run);
}

/** What a satellite shows, as its runners read it: `tab`, `empty` or `shell`, which the runners name,
 *  else a kind no runner names yet (`pending` before its slice settles, `layout` for a layout),
 *  which runs no key on `main`'s workspace. */
export function satelliteKind(slice: SliceView | null): string {
  if (!slice || slice.pending) return "pending";
  if (slice.shell === true) return "shell";
  if (slice.layoutRef != null) return "layout";
  return slice.items[0]?.kind ?? "empty";
}

/** Where a satellite dispatch came from: a native menu click, a frame's forwarded chord or a key
 *  the satellite's own keydown matched (which the menu never also sees). */
export type SatelliteDispatchSource = "menu" | "frame" | "key";

/** What a satellite sends `main` on `menu:action`, beside the native menu's bare id: the id and
 *  the path it came by. A frame's copy keeps `frame`, so once `main` has focus it pairs with
 *  the native menu copy of the same keystroke, which the menu now sends `main`. */
interface ForwardedMenuAction {
  id: string;
  source: "menu" | "frame";
}

/** Shows `main`, then hands it the action; a failed show still forwards. */
async function showMainAndForward(id: string, source: SatelliteDispatchSource): Promise<void> {
  await windowShowMain().catch((err: unknown) => {
    logger.warn("menu", `showing main for ${id} failed — ${String(err)}`);
  });
  // A satellite's own key was prevented, so no menu copy follows it: it forwards as a menu
  // arrival, which pairs with nothing.
  const payload: ForwardedMenuAction = { id, source: source === "frame" ? "frame" : "menu" };
  await emitTo(MAIN_WINDOW_LABEL, MENU_ACTION_EVENT, payload).catch((err: unknown) => {
    logger.warn("menu", `forwarding ${id} to main failed — ${String(err)}`);
  });
}

/** A satellite's dispatch of `id`, by the forward rule above. A chord pressed in a frame arrives
 *  by both the frame and the menu, so those two pair up and act once. */
export function dispatchSatelliteMenuAction(
  id: string,
  source: SatelliteDispatchSource = "menu",
): Promise<void> {
  if (source !== "key" && isTwinOfLastRun(id, source, Date.now())) return Promise.resolve();
  const action = id.startsWith("panel:") ? undefined : findShortcutAction(id);
  const ctx = { label: currentWindowLabel(), kind: satelliteKind(sliceSource().current()) };
  if (action && satelliteVerdict(action, ctx) === "done") return Promise.resolve();
  return showMainAndForward(id, source);
}

function onMenuAction(payload: string | ForwardedMenuAction): void {
  if (typeof payload !== "string") {
    // Only `main` is forwarded to; it runs the copy by the path it came, so a frame's copy and
    // the menu's pair up and act once, in either order.
    if (isMainWindow()) dispatchMenuAction(payload.id, payload.source);
    return;
  }
  if (isMainWindow()) dispatchMenuAction(payload);
  else void dispatchSatelliteMenuAction(payload);
}

/** Listens for `menu:action` on this window's webview handle while mounted. */
export function useMenuActionListener(): void {
  // The `cancelled` flag is load-bearing under React StrictMode: the first mount's cleanup runs
  // before `listen` resolves, and a leaked first listener would run each toggle twice.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    Promise.resolve()
      .then(() =>
        currentWebviewWindow().listen<string | ForwardedMenuAction>(MENU_ACTION_EVENT, (e) =>
          onMenuAction(e.payload),
        ),
      )
      .then((fn) => {
        if (cancelled) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch((err: unknown) => {
        logger.warn("menu", `${MENU_ACTION_EVENT} listen failed — ${String(err)}`);
      });
    return () => {
      cancelled = true;
      if (unlisten) safeUnlisten(unlisten);
    };
  }, []);
}
