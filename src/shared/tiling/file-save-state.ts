// SPDX-License-Identifier: MIT
/**
 * The save state of each open file, which a file app reports and the tab bar reads: Edited (text
 * the file doesn't hold yet), Saving…, Saved, or a failed save with its error in words. Keyed by
 * the file's path, so the body that writes it (a Markdown editor, the Excalidraw canvas) and the
 * bar that shows it need not know each other. Also the last outside change to a file (an agent's
 * or git's write) for the "Updated by ‹name›" footer.
 */
import { useSyncExternalStore } from "react";

export type SaveState =
  | { kind: "idle" }
  | { kind: "edited" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string }
  | { kind: "readonly" };

const IDLE: SaveState = { kind: "idle" };
const states = new Map<string, SaveState>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Reports `state` for the file at `path`; an equal state changes nothing. */
export function setFileSaveState(path: string, state: SaveState): void {
  const prev = states.get(path) ?? IDLE;
  if (
    prev.kind === state.kind &&
    (prev.kind !== "error" || prev.message === (state as typeof prev).message)
  )
    return;
  if (state.kind === "idle") states.delete(path);
  else states.set(path, state);
  notify();
}

export function fileSaveStateOf(path: string): SaveState {
  return states.get(path) ?? IDLE;
}

/** The file's save state; a render reading it redraws when it changes. */
export function useFileSaveState(path: string | null): SaveState {
  return useSyncExternalStore(subscribe, () => (path ? fileSaveStateOf(path) : IDLE));
}

/** A change to a file that CodeSense did not write from this tile. */
export interface OutsideUpdate {
  /** The writer: an agent's name when known, else "outside CodeSense". */
  name: string;
  /** When it landed, in ms. */
  at: number;
}

export const OUTSIDE_WRITER = "outside CodeSense";

const outside = new Map<string, OutsideUpdate>();
const writers = new Map<string, string>();
const ownWrites = new Map<string, number>();

/** Names the session that wrote `path`, when something knows it (an agent's file tool). */
export function noteFileWriter(path: string, name: string): void {
  writers.set(path, name);
}

/** Marks a write this app made to `path` just now, so the change it causes isn't reported as an
 *  outside one. */
export function noteOwnWrite(path: string, at = Date.now()): void {
  ownWrites.set(path, at);
}

/** The window after an own write in which a change to the file is that write's echo. */
export const OWN_WRITE_ECHO_MS = 2000;

/** Records a change to `path` at `at`, unless it is the echo of an own write. Returns whether it
 *  was recorded. */
export function noteOutsideChange(path: string, at = Date.now()): boolean {
  const own = ownWrites.get(path);
  if (own !== undefined && Math.abs(at - own) < OWN_WRITE_ECHO_MS) return false;
  outside.set(path, { name: writers.get(path) ?? OUTSIDE_WRITER, at });
  notify();
  return true;
}

export function outsideUpdateOf(path: string): OutsideUpdate | null {
  return outside.get(path) ?? null;
}

/** Forgets the outside change to `path` (the person edited, or dismissed it). */
export function clearOutsideUpdate(path: string): void {
  if (outside.delete(path)) notify();
}

/** The last outside change to the file; a render reading it redraws when it changes. */
export function useOutsideUpdate(path: string | null): OutsideUpdate | null {
  return useSyncExternalStore(subscribe, () => (path ? (outside.get(path) ?? null) : null));
}

/** Forgets everything, so a test starts clean. */
export function resetFileSaveStateForTests(): void {
  states.clear();
  outside.clear();
  writers.clear();
  ownWrites.clear();
  notify();
}
