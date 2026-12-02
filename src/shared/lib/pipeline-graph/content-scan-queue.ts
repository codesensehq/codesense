// SPDX-License-Identifier: MIT
import { listenScoped } from "@/shared/windows/listen-scoped";

import { scanPipelineTree, listContextFiles, type ContextFile } from "@/tauri/commands";
import type { DerivedPipelineTree } from "./types";
import { CONTEXT_INDEX_CHANGED_EVENT, type ContextIndexChangedPayload } from "@/tauri/events";

/** How long a scan without a partial channel has: Rust's `Deadline` budget. */
export const CONTENT_SCAN_TIMEOUT_MS = 10_000;
/**
 * How long a streaming scan's waiter goes without a partial before it is
 * stalled. Rust sends one at least every `MAX_PARTIAL_INTERVAL_MS` (10 s,
 * `pipeline_scanner/partial.rs`), which must stay below this.
 */
export const SCAN_STALL_MS = 15_000;

/** A deadline waiter's rejection, and the hook's stall frame with nothing to show. */
export const CONTENT_SCAN_TIMED_OUT =
  "Reading team context timed out. Retry when the scan finishes.";

/** One native read, shared by every waiter that asked for its key. */
interface Job {
  key: string;
  read: (onPartial: (tree: unknown) => void) => Promise<unknown>;
  /** The latest partial: a joiner gets it at once. */
  latest?: unknown;
  /** Set before the final resolve or reject: a partial after it is dropped. */
  settled: boolean;
  waiters: Set<Waiter>;
}
/** One `request` call. A stream waiter has `onPartial`; a deadline waiter has none. */
interface Waiter {
  resolve: (tree: unknown) => void;
  reject: (error: Error) => void;
  onPartial?: (tree: unknown) => void;
  onStall?: (stalled: boolean) => void;
  onStart?: () => void;
  stalled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  detach?: () => void;
}
interface Slot {
  whenIdle: Promise<void>;
  markIdle: () => void;
  running?: Job;
  next?: Job;
}

export interface ContentScanOptions<T> {
  /** Given, the waiter streams: it gets each partial and has no deadline, only a stall. */
  onPartial?: (tree: T) => void;
  /**
   * `true` after `SCAN_STALL_MS` with no activity on the scan, `false` on the next. A queued
   * follow-up's clock starts with its job: until then the running job's waiters count.
   */
  onStall?: (stalled: boolean) => void;
  /** The waiter's job is running: at once on joining the running job, else when it starts. */
  onStart?: () => void;
  /** A deadline waiter's time; it rejects then and the read runs on. */
  timeoutMs?: number;
  /** Aborting detaches the waiter: it rejects with `ContentScanDetached`. */
  signal?: AbortSignal;
}

export class ContentScanSuperseded extends Error {
  constructor(readonly whenIdle: Promise<void>) {
    super("Content scan superseded by a newer request.");
  }
}
/** The waiter's caller stopped waiting; the scan runs on for its other waiters. */
export class ContentScanDetached extends Error {
  constructor() {
    super("Content scan waiter detached.");
  }
}
function newSlot(): Slot {
  let markIdle!: () => void;
  const whenIdle = new Promise<void>((resolve) => {
    markIdle = resolve;
  });
  return { whenIdle, markIdle };
}

/** Started native reads cannot be aborted: keep their slot even after every waiter has gone. */
export function createContentScanQueue() {
  const owners = new Map<string, Slot>();
  const stall = (waiter: Waiter) => {
    clearTimeout(waiter.timer);
    waiter.timer = setTimeout(() => {
      waiter.stalled = true;
      waiter.onStall?.(true);
    }, SCAN_STALL_MS);
  };
  // Job start or a partial: every stream waiter on the running job counts again from now.
  const activity = (slot: Slot) => {
    for (const waiter of slot.running?.waiters ?? [])
      if (waiter.onPartial) {
        if (waiter.stalled) {
          waiter.stalled = false;
          waiter.onStall?.(false);
        }
        stall(waiter);
      }
  };
  const release = (waiter: Waiter) => {
    clearTimeout(waiter.timer);
    waiter.detach?.();
  };
  // A waiter leaves its job; a follow-up nobody waits for any more is dropped.
  const leave = (slot: Slot, job: Job, waiter: Waiter) => {
    job.waiters.delete(waiter);
    release(waiter);
    if (slot.next === job && job.waiters.size === 0) slot.next = undefined;
  };
  const start = (owner: string, slot: Slot, job: Job) => {
    slot.running = job;
    for (const waiter of [...job.waiters]) waiter.onStart?.();
    activity(slot);
    const settle = (finish: (waiter: Waiter) => void) => {
      job.settled = true;
      for (const waiter of job.waiters) {
        release(waiter);
        finish(waiter);
      }
      job.waiters.clear();
    };
    void Promise.resolve()
      .then(() =>
        job.read((tree) => {
          if (job.settled) return;
          job.latest = tree;
          for (const waiter of job.waiters) waiter.onPartial?.(tree);
          activity(slot);
        }),
      )
      .then(
        (tree) => settle((waiter) => waiter.resolve(tree)),
        (error: unknown) => {
          const reason = error instanceof Error ? error : new Error(String(error));
          settle((waiter) => waiter.reject(reason));
        },
      )
      .finally(() => {
        slot.running = undefined;
        const next = slot.next;
        slot.next = undefined;
        if (next?.waiters.size) start(owner, slot, next);
        else {
          owners.delete(owner);
          slot.markIdle();
        }
      });
  };
  return {
    request<T>(
      owner: string,
      key: string,
      read: (onPartial: (tree: T) => void) => Promise<T>,
      {
        onPartial,
        onStall,
        onStart,
        timeoutMs = CONTENT_SCAN_TIMEOUT_MS,
        signal,
      }: ContentScanOptions<T> = {},
    ): Promise<T> {
      if (signal?.aborted) return Promise.reject(new ContentScanDetached());
      const slot = owners.get(owner) ?? newSlot();
      owners.set(owner, slot);
      // A settled job is only waiting to leave the slot: a request for its key queues a new read.
      let job = [slot.running, slot.next].find(
        (candidate) => candidate && !candidate.settled && candidate.key === key,
      );
      if (!job) {
        job = { key, read: read as Job["read"], settled: false, waiters: new Set() };
        if (slot.running) {
          for (const waiter of slot.next?.waiters ?? []) {
            release(waiter);
            waiter.reject(new ContentScanSuperseded(slot.whenIdle));
          }
          slot.next = job;
        }
      }
      const joined = job;
      return new Promise<T>((resolve, reject) => {
        const waiter: Waiter = {
          resolve: resolve as Waiter["resolve"],
          reject,
          onPartial: onPartial as Waiter["onPartial"],
          onStall,
          onStart,
          stalled: false,
        };
        joined.waiters.add(waiter);
        // A joiner hears its job is running before it gets the latest partial.
        if (slot.running === joined) onStart?.();
        if (onPartial) {
          // A queued waiter's clock starts with its job (`start`).
          if (slot.running === joined) {
            stall(waiter);
            if (joined.latest !== undefined) onPartial(joined.latest as T);
          }
        } else
          waiter.timer = setTimeout(
            () => {
              leave(slot, joined, waiter);
              reject(new Error(CONTENT_SCAN_TIMED_OUT));
            },
            Math.max(0, timeoutMs),
          );
        if (signal) {
          const abort = () => {
            leave(slot, joined, waiter);
            reject(new ContentScanDetached());
          };
          signal.addEventListener("abort", abort, { once: true });
          waiter.detach = () => signal.removeEventListener("abort", abort);
        }
        if (!slot.running) start(owner, slot, joined);
      });
    },
  };
}

const scans = createContentScanQueue();

/** `scanPipelineTree`'s inputs: everything but `onPartial`, which never joins the key. */
type ScanInputs = [
  teamContentPath: string,
  pipelineRoot: string,
  scopePath: string,
  mainDoc: string,
  summaryHeadings?: readonly string[],
  configuredSourceRepos?: readonly string[],
  validTeams?: readonly string[],
];

export function requestContentScan(
  args: ScanInputs,
  {
    revision = 0,
    ...options
  }: ContentScanOptions<DerivedPipelineTree> & { revision?: string | number } = {},
) {
  const mode = options.onPartial ? "stream" : "deadline";
  // Only small scan inputs are serialized; the returned tree and the callbacks stay off this key path.
  return scans.request(
    args[0],
    JSON.stringify(["tree", mode, args, revision]),
    async (onPartial) => {
      const [teamContentPath, pipelineRoot, scopePath, mainDoc, headings, repos, teams] = args;
      // Without a channel the call is exactly the no-channel one.
      const tree = await (mode === "stream"
        ? scanPipelineTree(
            teamContentPath,
            pipelineRoot,
            scopePath,
            mainDoc,
            headings,
            repos,
            teams,
            onPartial,
          )
        : scanPipelineTree(...args));
      // Partials skip this: a dir not read yet may still show its read error later.
      const pending = [tree];
      while (pending.length) {
        const node = pending.pop()!;
        if (node.orderError?.startsWith("Failed to read directory:"))
          throw new Error(node.orderError);
        pending.push(...node.subEpics);
      }
      return tree;
    },
    options,
  );
}

// SV-PBF-267: the ONE place the frontend lists a folder's files. The backend now
// answers from the context index (no walk), so listings are cached per root and
// valid until the index publishes a newer generation. Every consumer (⌘P, the
// command palette, the move/copy picker, scratch occupancy) shares this cache and
// joins in-flight requests, instead of each listing the same root itself.

/** Prefix of the backend error for a root the context index does not hold. */
const NOT_INDEXED_PREFIX = "not indexed:";

/** True when `error` is the backend refusing a root that is not in the index. */
export function isNotIndexedError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.startsWith(NOT_INDEXED_PREFIX);
}

/** A message for a failed file listing: a plain explanation when the folder is not indexed. */
export function fileListErrorMessage(error: unknown): string {
  if (isNotIndexedError(error))
    return "This folder isn't part of your synced context yet, so its files can't be listed. Sync the team and try again.";
  return error instanceof Error ? error.message : String(error);
}

let indexGeneration = 0;
const fileIndexCache = new Map<string, ContextFile[]>();
const fileIndexInFlight = new Map<string, Promise<ContextFile[]>>();
const generationListeners = new Set<(generation: number) => void>();
let indexListener: Promise<() => void> | null = null;
// Lists are cached only while the generation listener is live: without it nothing
// would ever invalidate them.
let indexListening = false;

function attachIndexListener() {
  if (indexListener) return;
  indexListener = listenScoped<ContextIndexChangedPayload>(
    CONTEXT_INDEX_CHANGED_EVENT,
    "every-window",
    (event) => {
      const generation = event.payload?.generation;
      // Same or older generation: nothing changed that a cached list could miss.
      if (typeof generation === "number" && generation <= indexGeneration) return;
      indexGeneration = typeof generation === "number" ? generation : indexGeneration + 1;
      fileIndexCache.clear();
      for (const listener of [...generationListeners]) listener(indexGeneration);
    },
  ).then(
    (unlisten) => {
      indexListening = true;
      return unlisten;
    },
    () => () => {},
  );
}

/** Run `listener` whenever the index publishes a newer generation (cached lists are then dropped). */
export function onContextIndexGeneration(listener: (generation: number) => void): () => void {
  attachIndexListener();
  generationListeners.add(listener);
  return () => {
    generationListeners.delete(listener);
  };
}

/** The files under `root`: cached per (root, index generation), in-flight requests joined. */
export function requestContentFileIndex(root: string): Promise<ContextFile[]> {
  attachIndexListener();
  const cached = fileIndexCache.get(root);
  if (cached) return Promise.resolve(cached);
  const pending = fileIndexInFlight.get(root);
  if (pending) return pending;
  const startedAt = indexGeneration;
  const request = listContextFiles(root)
    .then((files) => {
      // A newer generation published while this ran: serve it, but do not cache it.
      if (indexListening && startedAt === indexGeneration) fileIndexCache.set(root, files);
      return files;
    })
    .finally(() => {
      if (fileIndexInFlight.get(root) === request) fileIndexInFlight.delete(root);
    });
  fileIndexInFlight.set(root, request);
  return request;
}

/** Test seam: forget every cached list and the known generation. */
export function resetContentFileIndexForTests() {
  fileIndexCache.clear();
  fileIndexInFlight.clear();
  generationListeners.clear();
  indexGeneration = 0;
  indexListening = false;
  void indexListener?.then((unlisten) => unlisten());
  indexListener = null;
}
