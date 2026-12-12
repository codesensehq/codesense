// SPDX-License-Identifier: MIT
/**
 * Autosave for a file tile: `touch()` after each edit starts (or restarts) a timer, and when the
 * file has been quiet for `delayMs` the scheduler calls `save`. `flush()` saves at once (⌘S, a
 * close) and resolves when the save settles. While `paused` (an outside change waits on the
 * person) no timer fires, and the edit stays queued for the save that follows the pause.
 */
export const AUTOSAVE_DELAY_MS = 1000;

export interface Autosave {
  /** An edit landed: save once the file has been quiet for the delay. */
  touch(): void;
  /** Save now, if anything is queued; resolves once the save settles. */
  flush(): Promise<void>;
  /** Pauses or resumes the timer; a resume with an edit queued starts it again. */
  pause(paused: boolean): void;
  /** Drops the timer and the queued edit. */
  cancel(): void;
}

export function createAutosave(
  save: () => Promise<void>,
  delayMs: number = AUTOSAVE_DELAY_MS,
): Autosave {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queued = false;
  let paused = false;
  let running: Promise<void> | null = null;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const arm = () => {
    clear();
    if (!queued || paused) return;
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, delayMs);
  };
  const run = (): Promise<void> => {
    clear();
    queued = false;
    const prev = running;
    const p: Promise<void> = (prev ? prev.then(save, save) : save()).finally(() => {
      if (running === p) running = null;
    });
    running = p;
    return p;
  };
  return {
    touch() {
      queued = true;
      arm();
    },
    flush() {
      if (queued) return run();
      return running ?? Promise.resolve();
    },
    pause(next) {
      paused = next;
      if (paused) clear();
      else arm();
    },
    cancel() {
      clear();
      queued = false;
    },
  };
}
