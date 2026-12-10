// SPDX-License-Identifier: MIT
/**
 * View actions for open app tiles (`tile_act`). The engine checks an agent's action against the
 * app's manifest, then asks the main window to deliver it. Each open app tile registers here by
 * its engine frame id; delivery posts the action into that tile's frame and waits for its
 * `codesense.app.onAction` handler. The answer goes back to the engine with `resolveAppAction`.
 * A reloaded or closed tile is gone from the registry, so a pending action is never replayed.
 *
 * Generic agent control rides the same request: `kind: "drive"` hands a tile driver op to the
 * frame's injected driver (`registerDriveTarget`), and its answer (elements, or an action's
 * outcome) goes back as the result.
 *
 * Pausing an agent (`app:drive-pause`, by session) stops its action in flight at the next
 * character or step: each op runs under an abort signal, aborted when its agent is paused.
 */
import { useEffect } from "react";
import { isMainWindow } from "@/shared/lib/current-window";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { resolveAppAction } from "@/tauri/commands";
import { logger } from "@/shared/lib/logger";
import { driveHostTile, type HostDriveOp } from "@/features/dashboard/lib/tile-driver/host-driver";

export type DeliverAppAction = (action: string, args: Record<string, unknown>) => Promise<void>;
/** Hands one tile driver op (`snapshot`, or `act` by ref) to the frame; resolves with its answer.
 *  `signal` aborts when the acting agent is paused: the frame stops at its next yield point. */
export type DriveTile = (op: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
export type AppActionRequest =
  | {
      requestId: string;
      frameId: string;
      kind?: undefined;
      action: string;
      args?: Record<string, unknown>;
    }
  /** Generic agent control (`tile_read` elements, `tile_act` by ref): the tile driver's op. */
  | { requestId: string; frameId: string; kind: "drive"; op: Record<string, unknown> }
  /** The same on a host-rendered tile in this window, by its tile key. */
  | { requestId: string; tile: string; kind: "host"; op: HostDriveOp };

const targets = new Map<string, DeliverAppAction>();
const driveTargets = new Map<string, DriveTile>();

/** The agents paused now, by session, and each one's actions in flight. */
const pausedSessions = new Set<string>();
const inFlight = new Map<string, Set<AbortController>>();

/** The session acting in a drive op: the one its engine event names. */
function sessionOf(op: unknown): string | null {
  const by = (op as { event?: { by?: { session?: unknown } } } | null)?.event?.by;
  return typeof by?.session === "string" ? by.session : null;
}

/** An abort signal for one op of `session`, aborted if that agent is or becomes paused. */
function watchPause(session: string | null): { signal?: AbortSignal; done: () => void } {
  if (!session) return { done: () => {} };
  const controller = new AbortController();
  if (pausedSessions.has(session)) controller.abort();
  const running = inFlight.get(session) ?? new Set<AbortController>();
  running.add(controller);
  inFlight.set(session, running);
  return {
    signal: controller.signal,
    done: () => {
      running.delete(controller);
      if (running.size === 0) inFlight.delete(session);
    },
  };
}

/** The engine paused (`true`) or resumed `session`: its actions in flight stop when paused. */
export function setSessionPaused(session: string, paused: boolean): void {
  if (!paused) {
    pausedSessions.delete(session);
    return;
  }
  pausedSessions.add(session);
  for (const controller of inFlight.get(session) ?? []) controller.abort();
}

/** Registers the open tile `frameId`'s tile driver; returns its unregister. */
export function registerDriveTarget(frameId: string, drive: DriveTile): () => void {
  driveTargets.set(frameId, drive);
  return () => {
    if (driveTargets.get(frameId) === drive) driveTargets.delete(frameId);
  };
}

/** Registers the open tile `frameId`; returns its unregister. */
export function registerAppActionTarget(frameId: string, deliver: DeliverAppAction): () => void {
  targets.set(frameId, deliver);
  return () => {
    if (targets.get(frameId) === deliver) targets.delete(frameId);
  };
}

/** The frame ids of the open tiles that can take actions now. */
export function appActionTargets(): string[] {
  return [...targets.keys()];
}

/** Delivers one request and answers the engine. Never throws. */
export async function runAppActionRequest(
  request: AppActionRequest,
  resolve = resolveAppAction,
): Promise<void> {
  let ok = false;
  let error: string | null = null;
  let result: unknown = null;
  try {
    if (request.kind === "drive") {
      const drive = driveTargets.get(request.frameId);
      if (!drive) throw new Error("the tile is not open; it closed or reloaded");
      const pause = watchPause(sessionOf(request.op));
      try {
        const op = request.op ?? {};
        result = await (pause.signal ? drive(op, pause.signal) : drive(op));
      } finally {
        pause.done();
      }
    } else if (request.kind === "host") {
      const pause = watchPause(sessionOf(request.op));
      try {
        result = await (pause.signal
          ? driveHostTile(request.tile, request.op, document, pause.signal)
          : driveHostTile(request.tile, request.op));
      } finally {
        pause.done();
      }
    } else {
      const deliver = targets.get(request.frameId);
      if (!deliver) throw new Error("the tile is not open; it closed or reloaded");
      await deliver(request.action, request.args ?? {});
    }
    ok = true;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  try {
    if (request.kind === "drive" || request.kind === "host")
      await resolve(request.requestId, ok, error, result);
    else await resolve(request.requestId, ok, error);
  } catch (e) {
    logger.error("mcp", `app action reply failed: ${String(e)}`);
  }
}

/** Pushes changed settings into one open tile instance's frame. */
export type PushAppSettings = (settings: Record<string, unknown>) => void;
export type AppSettingsChange = { frameIds: string[]; settings: Record<string, unknown> };

const settingsTargets = new Map<string, PushAppSettings>();

/** Registers the open tile `frameId` for settings changes; returns its unregister. */
export function registerAppSettingsTarget(frameId: string, push: PushAppSettings): () => void {
  settingsTargets.set(frameId, push);
  return () => {
    if (settingsTargets.get(frameId) === push) settingsTargets.delete(frameId);
  };
}

/** Hands a settings change to every open frame of the instance in this window. */
export function runAppSettingsChange(change: AppSettingsChange): void {
  for (const frameId of change.frameIds ?? [])
    settingsTargets.get(frameId)?.(change.settings ?? {});
}

export function useAppActionBridge() {
  useEffect(() => {
    if (!isMainWindow()) return;
    // Rust sends it to main alone (`emit_to_owner`).
    const unlisten = listenScoped<AppActionRequest>("app:action-request", "main-only", (event) => {
      void runAppActionRequest(event.payload);
    });
    const unlistenPause = listenScoped<{ session: string }>("app:drive-pause", "main-only", (e) =>
      setSessionPaused(e.payload.session, true),
    );
    const unlistenResume = listenScoped<{ session: string }>("app:drive-resume", "main-only", (e) =>
      setSessionPaused(e.payload.session, false),
    );
    const unlistenSettings = listenScoped<AppSettingsChange>(
      "app:settings-changed",
      "main-only",
      (event) => runAppSettingsChange(event.payload),
    );
    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
      unlistenSettings.then(safeUnlisten).catch(() => {});
      unlistenPause.then(safeUnlisten).catch(() => {});
      unlistenResume.then(safeUnlisten).catch(() => {});
    };
  }, []);
}
