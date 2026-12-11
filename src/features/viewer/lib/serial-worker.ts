// SPDX-License-Identifier: MIT
/**
 * A worker that reads untrusted files one at a time, off the main thread. A file that takes
 * longer than `timeoutMs` is a limit tripped: the worker is terminated, a new one serves the
 * next file, and that file's caller gets `timeoutError()`. A crashed worker fails the file it
 * held and is made again. A caller that no longer needs its file aborts: a file still waiting is
 * dropped, and one being read is answered with the abort, so a burst of reloads reads only what
 * is still wanted.
 */
export interface SerialWorkerOptions<Out> {
  make: () => Worker;
  timeoutMs: number;
  timeoutError: () => Error;
  /** The answer in a reply (`id` already matched): its value, or the Error it carries. */
  reply: (data: unknown) => Out | Error;
}

interface Job<Out> {
  id: number;
  message: Record<string, unknown>;
  transfer: Transferable[];
  resolve: (value: Out) => void;
  reject: (e: Error) => void;
}

const aborted = () => new DOMException("The read was no longer needed", "AbortError");

export function serialWorker<Out>(options: SerialWorkerOptions<Out>) {
  let worker: Worker | null = null;
  let nextId = 1;
  let current: (Job<Out> & { timer: ReturnType<typeof setTimeout> }) | null = null;
  const waiting: Job<Out>[] = [];

  function stop(made: Worker) {
    made.terminate();
    if (worker === made) worker = null;
  }

  function finish() {
    if (current) clearTimeout(current.timer);
    current = null;
    runNext();
  }

  function ensure(): Worker {
    if (worker) return worker;
    const made = options.make();
    made.addEventListener("message", (event: MessageEvent<{ id: number }>) => {
      if (!current || current.id !== event.data.id) return;
      const job = current;
      const out = options.reply(event.data);
      if (out instanceof Error) job.reject(out);
      else job.resolve(out);
      finish();
    });
    made.addEventListener("error", (event) => {
      const job = current;
      stop(made);
      if (job) {
        job.reject(new Error(event.message || "The file reader stopped"));
        finish();
      }
    });
    worker = made;
    return made;
  }

  function runNext() {
    if (current) return;
    const job = waiting.shift();
    if (!job) return;
    const made = ensure();
    current = {
      ...job,
      timer: setTimeout(() => {
        stop(made);
        job.reject(options.timeoutError());
        finish();
      }, options.timeoutMs),
    };
    try {
      made.postMessage({ id: job.id, ...job.message }, job.transfer);
    } catch (e) {
      stop(made);
      job.reject(e instanceof Error ? e : new Error(String(e)));
      finish();
    }
  }

  /** Reads `message` in the worker, handing it `transfer` (not copied). */
  return function run(
    message: Record<string, unknown>,
    transfer: Transferable[],
    signal?: AbortSignal,
  ): Promise<Out> {
    return new Promise<Out>((resolve, reject) => {
      if (signal?.aborted) return reject(aborted());
      const job: Job<Out> = { id: nextId++, message, transfer, resolve, reject };
      signal?.addEventListener(
        "abort",
        () => {
          const at = waiting.indexOf(job);
          if (at >= 0) waiting.splice(at, 1);
          // A job being read is answered now; its late reply finds it settled and is ignored.
          reject(aborted());
        },
        { once: true },
      );
      waiting.push(job);
      runNext();
    });
  };
}
