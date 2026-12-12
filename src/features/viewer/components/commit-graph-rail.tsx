// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useMemo, useRef } from "react";

import { cn } from "@/lib/utils";
import { useNow } from "@/shared/hooks/use-now";
import { formatAgo } from "@/shared/lib/format-updated-ago";
import { VirtualList, type VirtualListHandle } from "@/shared/components/virtual-list";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useAsyncGraphLayout } from "@/shared/lib/commit-graph/use-async-graph-layout";
import type { CommitGraphRow, CommitLaneInput } from "@/shared/lib/commit-graph/layout";
import { commitRowDraw } from "@/shared/lib/commit-graph/row-geometry";
import type { RefLabel, SourceCommitGraphEntry } from "@/features/git-sync/lib/types";

import { useSourceCommitGraph } from "../lib/use-source-diff";

const ROW_H = 46;
/** The diff tile's history rows: fixed 40 px so the rails of neighbouring rows line up. */
const HISTORY_ROW_H = 40;
const LANE_COLORS = [
  "var(--cs-status-renamed)",
  "var(--cs-git-conflict)",
  "var(--cs-status-needs)",
  "var(--cs-status-busy)",
  "var(--cs-git-deleted)",
  "var(--cs-git-added)",
  "var(--cs-code-keyword)",
  "var(--cs-code-string)",
];
const WORKING_COLOR = "var(--cs-status-modified)";
const laneColor = (lane: number) => LANE_COLORS[lane % LANE_COLORS.length];
const LANE_W = 14;
const NODE_R = 4;

export interface WorkingSummary {
  files: number;
  added: number;
  removed: number;
}

/** The pinned Working-tree node (index 0), the commits, then a load-more sentinel. */
type RailItem =
  | { kind: "working" }
  | { kind: "commit"; entry: SourceCommitGraphEntry; row: CommitGraphRow | null; index: number }
  | { kind: "sentinel" };

/** A linear fallback row (single lane) — used per-row while the async lane layout
 *  is still computing, or if it failed (AC-10: never a blank/hung rail). */
function linearRow(sha: string, hasParent: boolean): CommitGraphRow {
  return { sha, lane: 0, parentLanes: hasParent ? [0] : [], incoming: [sha] };
}

function RefPill({ label }: { label: RefLabel }) {
  if (label.kind === "head") {
    return (
      <span className="rounded-sm bg-[var(--primary)] px-1 text-[0.6rem] font-semibold uppercase leading-4 text-[var(--primary-foreground)]">
        HEAD
      </span>
    );
  }
  const tone =
    label.kind === "remote"
      ? "text-[var(--node-text-muted)] border-[var(--border)]"
      : label.kind === "tag"
        ? "text-[var(--warning,#b58900)] border-[var(--border)]"
        : "text-[var(--foreground)] border-[var(--border)]";
  return (
    <span
      className={cn("truncate rounded-sm border px-1 text-[0.6rem] leading-4", tone)}
      title={label.name}
    >
      {label.name}
    </span>
  );
}

/** One commit row: the per-row SVG lanes + node dot, then sha / subject / refs. In the
 *  history variant the rows are 40 px, coloured by lane, two lines (subject, then
 *  author · time · sha and the ref chips), and a merge commit's dot is hollow. */
function CommitRow({
  entry,
  row,
  laneCount,
  isHead,
  selected,
  onSelect,
  compact,
  history,
  detached,
  now,
}: {
  entry: SourceCommitGraphEntry;
  row: CommitGraphRow;
  laneCount: number;
  isHead: boolean;
  selected: boolean;
  onSelect: () => void;
  compact: boolean;
  history: boolean;
  detached: boolean;
  now: number;
}) {
  const draw = commitRowDraw(row);
  const rowH = history ? HISTORY_ROW_H : ROW_H;
  const width = Math.max(1, laneCount) * LANE_W;
  const cx = (lane: number) => (lane + 0.5) * LANE_W;
  const cy = (y: number) => y * rowH;
  const isMerge = entry.parents.length > 1;
  const nodeColor = history
    ? laneColor(draw.nodeLane)
    : isHead
      ? "var(--primary)"
      : "var(--foreground)";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-testid={`commit-row-${entry.sha}`}
      data-merge={isMerge || undefined}
      className={cn(
        "flex h-full w-full items-stretch gap-2 rounded px-1 text-left transition-colors",
        selected ? "bg-[var(--muted)]" : "hover:bg-[var(--muted)]/50",
      )}
    >
      <svg
        width={width}
        height={rowH}
        className="shrink-0"
        aria-hidden
        style={{ overflow: "visible" }}
      >
        {draw.segments.map((s, i) => (
          <line
            key={i}
            x1={cx(s.x1)}
            y1={cy(s.y1)}
            x2={cx(s.x2)}
            y2={cy(s.y2)}
            stroke={history ? laneColor(Math.max(s.x1, s.x2)) : "var(--border)"}
            strokeWidth={1.5}
          />
        ))}
        <circle
          cx={cx(draw.nodeLane)}
          cy={cy(0.5)}
          r={NODE_R}
          fill={history && isMerge ? "var(--background)" : nodeColor}
          stroke={history && isMerge ? nodeColor : isHead ? "var(--primary)" : "var(--background)"}
          strokeWidth={history && isMerge ? 2 : isHead ? 2 : 1}
        />
      </svg>
      {history ? (
        <span className="flex min-w-0 flex-col justify-center">
          <span className="truncate text-xs text-[var(--foreground)]" title={entry.subject}>
            {entry.subject}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-[0.65rem] text-[var(--node-text-muted)]">
            <span className="truncate">
              {entry.author} · {formatAgo(entry.committedAt * 1000, now)}
              {compact ? "" : ` · ${entry.shortSha}`}
            </span>
            {isHead && detached && <span className="shrink-0">HEAD (detached)</span>}
            {entry.refs
              .filter((r) => !(r.kind === "head" && detached))
              .map((r) => (
                <RefPill key={`${r.kind}:${r.name}`} label={r} />
              ))}
          </span>
        </span>
      ) : (
        /* One line so the row height stays a fixed ROW_H — the per-row SVG lane
           geometry (`cy = y * rowH`) assumes it, and variable height would clip
           the content + misalign the node dot on ref-decorated rows (review r1). */
        <span className="flex min-w-0 items-center gap-1.5">
          {!compact && (
            <code className="shrink-0 text-[0.65rem] text-[var(--node-text-muted)]">
              {entry.shortSha}
            </code>
          )}
          {entry.refs.map((r) => (
            <RefPill key={`${r.kind}:${r.name}`} label={r} />
          ))}
          <span className="truncate text-xs text-[var(--foreground)]" title={entry.subject}>
            {entry.subject}
          </span>
        </span>
      )}
    </button>
  );
}

/**
 * SLW-WD-9 — the commit-graph History rail. A virtualized list of a pinned
 * Working-tree node + the all-refs commit graph (per-row SVG lanes, ref labels, a
 * HEAD marker), served by `useSourceCommitGraph` (paged + cached + nonce-live) and
 * laid out off-thread by `useAsyncGraphLayout`. Selection is by sha in the store
 * so the pane the overlay renders survives paging / virtualization (RD-11).
 */
export function CommitGraphRail({
  ws,
  worktreeNonce,
  activeTabSessionId,
  selected,
  onSelect,
  compact = false,
  history = false,
  working,
}: {
  ws: { id: string; cwd: string };
  worktreeNonce: number;
  /** SW-TP CAP-3: the active tab's sessionId — selected-sha state is per-tab now. */
  activeTabSessionId: string | undefined;
  /** Controlled mode (the diff tile): the picked sha (null = Working tree) and its
   *  setter replace the per-tab store selection. Both come together or not at all. */
  selected?: string | null;
  onSelect?: (sha: string | null) => void;
  /** A narrow host: drop the short sha column and keep the subject. */
  compact?: boolean;
  /** The diff tile's drawing: 40 px two-line rows, lane colours, hollow merge dots, a lane
   *  legend and the working-changes row with its summary. */
  history?: boolean;
  /** History only: the working changes' totals; `null` hides the row (nothing uncommitted);
   *  `undefined` keeps it without a summary. */
  working?: WorkingSummary | null;
}) {
  const { entries, loading, loadingMore, error, hasMore, loadMore } = useSourceCommitGraph(
    ws.id,
    ws.cwd,
    worktreeNonce,
    true,
  );

  const laneInput = useMemo<CommitLaneInput[]>(
    () => entries.map((e) => ({ sha: e.sha, parents: e.parents })),
    [entries],
  );
  const { layout, layoutFailed } = useAsyncGraphLayout(laneInput);

  const storeSha = useViewerStore((s) =>
    activeTabSessionId ? (s.sourceDiffSelectedSha[activeTabSessionId] ?? null) : null,
  );
  const setStoreSha = useViewerStore((s) => s.setSourceDiffSelectedSha);
  const controlled = onSelect !== undefined;
  const selectedSha = controlled ? (selected ?? null) : storeSha;
  const setSelectedSha = useCallback(
    (_sessionId: string, sha: string | null) => {
      if (onSelect) onSelect(sha);
      else setStoreSha(_sessionId, sha);
    },
    [onSelect, setStoreSha],
  );

  const headIndex = useMemo(
    () => entries.findIndex((e) => e.refs.some((r) => r.kind === "head")),
    [entries],
  );

  const now = useNow(history, 60_000);
  const hideWorking = history && working === null;
  const listRef = useRef<VirtualListHandle>(null);
  // RD-7: jump to HEAD ONCE on open (after the first layout settles), not on every
  // re-layout / page append — those must not yank the user's scroll.
  const jumpedRef = useRef(false);
  useEffect(() => {
    if (jumpedRef.current || loading || entries.length === 0) return;
    // Only LATCH once we actually jumped — if HEAD isn't in the loaded pages yet
    // (HEAD on a non-tip branch), leave it un-latched so a later page that brings
    // HEAD in still recenters (review r1). +1 for the pinned Working node at row 0.
    if (headIndex >= 0) {
      listRef.current?.scrollToIndex(headIndex + (hideWorking ? 0 : 1), { align: "center" });
      jumpedRef.current = true;
    }
  }, [loading, entries.length, headIndex, hideWorking]);

  // HEAD on a commit no local branch points at is a detached HEAD.
  const detached = headIndex >= 0 && !entries[headIndex].refs.some((r) => r.kind === "local");
  const rowH = history ? HISTORY_ROW_H : ROW_H;

  const items = useMemo<RailItem[]>(() => {
    const rows: RailItem[] = hideWorking ? [] : [{ kind: "working" }];
    entries.forEach((entry, index) =>
      rows.push({ kind: "commit", entry, row: layout.rows[index] ?? null, index }),
    );
    if (hasMore) rows.push({ kind: "sentinel" });
    return rows;
  }, [entries, layout, hasMore, hideWorking]);

  const laneCount = Math.max(1, layout.width);

  const renderWorking = useCallback(
    () => (
      <button
        type="button"
        onClick={() => setSelectedSha(activeTabSessionId ?? "", null)}
        aria-pressed={selectedSha === null}
        data-testid="commit-row-working"
        className={cn(
          "flex h-full w-full items-center gap-2 rounded px-1 text-left text-xs transition-colors",
          selectedSha === null ? "bg-[var(--muted)]" : "hover:bg-[var(--muted)]/50",
        )}
      >
        <span className="shrink-0" style={{ width: LANE_W }} aria-hidden>
          <svg width={LANE_W} height={rowH}>
            <circle
              cx={LANE_W / 2}
              cy={rowH / 2}
              r={NODE_R}
              fill="none"
              stroke={history ? WORKING_COLOR : "var(--foreground)"}
              strokeWidth={1.5}
              strokeDasharray="2 2"
            />
          </svg>
        </span>
        {history ? (
          <span className="flex min-w-0 flex-col justify-center">
            <span className="font-medium text-[var(--foreground)]">Working changes</span>
            {working && (
              <span className="truncate text-[0.65rem] text-[var(--node-text-muted)]">
                {working.files} {working.files === 1 ? "file" : "files"} · +{working.added} −
                {working.removed} · not committed
              </span>
            )}
          </span>
        ) : (
          <span className="font-medium text-[var(--foreground)]">Working tree</span>
        )}
      </button>
    ),
    [activeTabSessionId, selectedSha, setSelectedSha, history, working, rowH],
  );

  const renderItem = useCallback(
    (item: RailItem) => {
      if (item.kind === "working") return renderWorking();
      if (item.kind === "sentinel") {
        return <LoadMoreSentinel onReach={loadMore} count={entries.length} loading={loadingMore} />;
      }
      const row = item.row ?? linearRow(item.entry.sha, item.entry.parents.length > 0);
      return (
        <CommitRow
          entry={item.entry}
          row={row}
          laneCount={item.row ? laneCount : 1}
          isHead={item.index === headIndex}
          selected={selectedSha === item.entry.sha}
          onSelect={() => setSelectedSha(activeTabSessionId ?? "", item.entry.sha)}
          compact={compact}
          history={history}
          detached={detached}
          now={now}
        />
      );
    },
    [
      renderWorking,
      selectedSha,
      activeTabSessionId,
      setSelectedSha,
      laneCount,
      headIndex,
      compact,
      history,
      detached,
      now,
      loadMore,
      loadingMore,
      entries.length,
    ],
  );

  // The history variant keeps its working-changes row above the graph's own states: what is
  // uncommitted doesn't depend on the commit graph loading.
  const pinnedWorking =
    history && !hideWorking ? <div style={{ height: rowH }}>{renderWorking()}</div> : null;

  if (loading) {
    return (
      <div>
        {pinnedWorking}
        <div className="space-y-1.5 p-1" aria-hidden data-testid="commit-graph-skeleton">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-8 animate-pulse rounded bg-[var(--muted)]/50" />
          ))}
        </div>
      </div>
    );
  }

  // Only the COLD (first-page) error blanks the rail. A load-older (page-N) failure
  // must NOT discard the graph already on screen (AC-10 "never a blank rail",
  // review r1): entries are present, so keep them — the failed page just stops
  // appending (the sentinel's key is stable on error, so it won't retry-loop).
  if (error && entries.length === 0) {
    return (
      <div>
        {pinnedWorking}
        <p className="px-1 py-1 text-xs text-[var(--destructive)]" data-testid="commit-graph-error">
          Couldn’t load the commit graph.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {layoutFailed && (
        <p className="px-1 pb-1 text-[0.65rem] text-[var(--node-text-muted)]">
          Showing a linear view.
        </p>
      )}
      {history && <LaneLegend entries={entries} layout={layout.rows} />}
      <VirtualList<RailItem>
        ref={listRef}
        items={items}
        estimateSize={rowH}
        overscan={8}
        getKey={(item) =>
          item.kind === "commit"
            ? item.entry.sha
            : item.kind === "sentinel"
              ? `sentinel-${entries.length}`
              : "working"
        }
        className="min-h-0 flex-1 overflow-y-auto"
        data-testid={`commit-graph-rail-${ws.id}`}
        renderItem={renderItem}
      />
    </div>
  );
}

/** "All branches" and each local branch's lane colour, so a rail can be read by name. */
function LaneLegend({
  entries,
  layout,
}: {
  entries: SourceCommitGraphEntry[];
  layout: CommitGraphRow[];
}) {
  const lanes = useMemo(() => {
    const out: { name: string; lane: number }[] = [];
    entries.forEach((e, i) => {
      for (const r of e.refs) {
        if (r.kind === "local") out.push({ name: r.name, lane: layout[i]?.lane ?? 0 });
      }
    });
    return out;
  }, [entries, layout]);
  return (
    <div
      data-testid="commit-graph-legend"
      className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1 pb-1 text-[0.65rem] text-[var(--node-text-muted)]"
    >
      <span>All branches</span>
      {lanes.map((l) => (
        <span key={l.name} className="inline-flex items-center gap-1">
          <i
            aria-hidden
            className="inline-block h-0.5 w-3"
            style={{ background: laneColor(l.lane) }}
          />
          {l.name}
        </span>
      ))}
    </div>
  );
}

/** The load-older trigger: mounts when scrolled near the bottom (virtualized), so
 *  its mount effect appends the next page. Keyed by `count` so it re-mounts after
 *  each append and can fire again while still in view (AC-7). */
function LoadMoreSentinel({
  onReach,
  loading,
}: {
  onReach: () => void;
  count: number;
  loading: boolean;
}) {
  useEffect(() => {
    onReach();
    // Fire once per mount; the parent re-keys this by `count` so a new page
    // remounts it. `onReach` itself guards hasMore/in-flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="flex h-full items-center px-2 text-[0.65rem] text-[var(--node-text-muted)]">
      {loading ? "Loading older commits…" : "…"}
    </div>
  );
}
