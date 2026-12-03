// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Skeleton } from "@/components/ui/skeleton";
import { AppButton } from "@/shared/components/app-button";
import { usePrefersReducedMotion } from "@/shared/lib/use-prefers-reduced-motion";
import {
  COLD_AFTER_MS,
  REFRESHING_AFTER_MS,
  SLOW_AFTER_MS,
  type NavReadState,
  type ReadStateKind,
} from "@/shared/lib/pipeline-graph/read-state";
import { readStatusCopy, type ReadStatusCopy } from "@/shared/lib/pipeline-graph/read-state-copy";

/** The status line fades this long when its state clears. */
const FADE_MS = 150;
const SKELETON_ROWS = ["w-2/3", "w-1/2", "w-3/5", "w-2/5", "w-1/2", "w-3/4"];

/** Which of a state's delays has passed since it began: shown (cold, refreshing) or slow (partial). */
type Passed = { kind: ReadStateKind | null; passed: "shown" | "slow" | null };

function delaysOf(kind: ReadStateKind | null): [number, Passed["passed"]][] {
  if (kind === "cold") return [[COLD_AFTER_MS, "shown"]];
  if (kind === "refreshing") return [[REFRESHING_AFTER_MS, "shown"]];
  if (kind === "partial") return [[SLOW_AFTER_MS, "slow"]];
  return [];
}

/**
 * The file list's one status line, under its filter row: reading, stopped or failed. A failure
 * before anything was read is a block in the list's place. Empty is the list's own block.
 */
export function NavReadStatus({
  state,
  rootPath,
  teamName,
}: {
  state: NavReadState | null;
  rootPath: string;
  teamName: string;
}) {
  const kind = state?.kind ?? null;
  const reduceMotion = usePrefersReducedMotion();
  // The UX timers run from the state's entry, not from the read's start.
  const [timer, setTimer] = useState<Passed>({ kind, passed: null });
  // A state entered again (partial after Continue reading) starts its delays over.
  if (timer.kind !== kind) setTimer({ kind, passed: null });
  const passed = timer.kind === kind ? timer.passed : null;
  useEffect(() => {
    const ids = delaysOf(kind).map(([ms, step]) =>
      setTimeout(() => setTimer({ kind, passed: step }), ms),
    );
    return () => ids.forEach(clearTimeout);
  }, [kind]);

  const waiting = (kind === "cold" || kind === "refreshing") && passed !== "shown";
  const progress = state?.progress;
  const stalled = state?.stalled;
  const failure = state?.failure;
  const source = state?.source;
  const slow = passed === "slow";
  const copy = useMemo(
    () =>
      kind && source && kind !== "empty" && !waiting
        ? readStatusCopy({ kind, source, progress, stalled, slow, failure, rootPath, teamName })
        : null,
    [kind, source, progress, stalled, slow, failure, rootPath, teamName, waiting],
  );

  // The last line stays a moment while it fades out.
  const [last, setLast] = useState<{ copy: ReadStatusCopy; kind: ReadStateKind } | null>(null);
  if (copy && kind && last?.copy !== copy) setLast({ copy, kind });
  const fading = !copy && last !== null && !last.copy.block && !reduceMotion;
  useEffect(() => {
    if (copy || !last) return;
    const id = setTimeout(() => setLast(null), fading ? FADE_MS : 0);
    return () => clearTimeout(id);
  }, [copy, last, fading]);

  const shown = copy ?? (fading ? last?.copy : null);
  if (!shown) return null;
  const shownKind = copy ? kind! : last!.kind;
  const retry = state?.retry;
  const action =
    shown.action && retry ? (
      <AppButton type="button" variant="outline" size="xs" onClick={retry}>
        {shown.action}
      </AppButton>
    ) : null;

  if (shown.block) {
    const details = [failure?.raw, failure?.path ?? rootPath].filter(Boolean).join("\n");
    return (
      <div
        role="alert"
        data-testid="nav-read-status"
        data-read-state={shownKind}
        className="flex flex-col items-center gap-1 px-3 pt-[72px] text-center text-xs leading-normal text-muted-foreground"
      >
        <AlertTriangle size={16} className="text-destructive" aria-hidden />
        <p className="font-medium text-foreground">{shown.title}</p>
        <p>{shown.detail}</p>
        <div className="flex gap-1.5 pt-1">
          {action}
          <AppButton
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void navigator.clipboard?.writeText(details)}
          >
            Copy details
          </AppButton>
        </div>
        <p className="text-muted-foreground/80">{shown.hint}</p>
      </div>
    );
  }

  const fadeClass = cn(
    "transition-opacity duration-150 motion-reduce:transition-none",
    fading && "opacity-0",
  );
  if (shown.tone !== "neutral") {
    return (
      <InlineAlert
        severity={shown.tone === "danger" ? "error" : "warning"}
        title={shown.title}
        action={action}
        data-testid="nav-read-status"
        data-read-state={shownKind}
        className={cn("mx-2 mt-1", fadeClass)}
      >
        {shown.detail}
      </InlineAlert>
    );
  }

  const bar =
    shownKind === "partial" && progress && progress.dirsPending === 0 && progress.filesSeen > 0
      ? (progress.filesSeen - progress.filesPending) / progress.filesSeen
      : null;
  return (
    <div data-testid="nav-read-status" data-read-state={shownKind} className={fadeClass}>
      <p
        role="status"
        className="flex items-center gap-1.5 px-2 pt-1 text-xs text-muted-foreground"
      >
        <Loader2 size={12} className="shrink-0 motion-safe:animate-spin" aria-hidden />
        <span>{shown.title}</span>
        {shown.count && (
          <span aria-hidden className="ml-auto tabular-nums">
            {shown.count}
          </span>
        )}
      </p>
      {shown.detail && <p className="px-2 text-xs text-muted-foreground">{shown.detail}</p>}
      {bar !== null && (
        <div
          aria-hidden
          className="mx-2 mt-1 h-0.5 rounded-full bg-muted"
          data-testid="nav-read-bar"
        >
          <div
            className="h-full rounded-full bg-muted-foreground/60"
            style={{ width: `${Math.round(bar * 100)}%` }}
          />
        </div>
      )}
      {shownKind === "cold" && (
        <div aria-hidden className="p-1" data-testid="nav-read-skeleton">
          {SKELETON_ROWS.map((width, i) => (
            <div key={i} className="flex h-6 items-center px-2">
              <Skeleton className={cn("h-3", width)} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
