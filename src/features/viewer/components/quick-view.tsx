// SPDX-License-Identifier: MIT
import { X } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "@/components/ui/button";
import { ExcalidrawViewer } from "@/features/dashboard/components/excalidraw-viewer";
import { renderViewer } from "@/shared/lib/render-viewer";
import { basename } from "@/shared/lib/path";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { getViewerFileType } from "@/shared/lib/viewer-file-type";
import { ROW_POPUP_ATTR, isCmdW } from "@/shared/lib/focus-utils";
import { ScopedPortal } from "@/shared/lib/warm-scopes";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { useOrgStore } from "@/shared/stores/org-store";
import { tileBodyKinds } from "@/features/shell/components/tile-body-kinds";

import {
  QUICK_VIEW_TRIGGER_ATTR,
  closeQuickView,
  openQuickView,
  quickViewTargetHeld,
  usePeekedTileKey,
  useQuickViewFull,
  useQuickViewTarget,
  type QuickViewFile,
  type QuickViewTile,
} from "../lib/quick-view-store";
import { fileTileKeyOf, onScreenCellHolding } from "../lib/tile-key-actions";
import { KIND_ICONS } from "./tile-tab-bar";
import { tabFaceOfKey } from "./tile-tab-faces";
import { Kbd } from "./worktree-editor/editor-states";

const GAP = 8;
const WIDTH = 620;
/** Where the view sits with no left column on screen. */
const FALLBACK_LEFT = 264;

/** The view's left edge: just right of the left column, as the agent list's popover sits. */
function besideLeftColumn(): number {
  // The shown team's column: a warm team kept hidden has one too.
  const column = queryShown('[data-slot-id="file-nav"]');
  const right = column?.getBoundingClientRect().right ?? 0;
  return right > 0 ? right + GAP : FALLBACK_LEFT;
}

/**
 * The quick view: one sheet beside the left column for looking at a thing without opening it.
 * Its header names the thing, with Open (into the focused group), or Go to tile when a tile
 * already holds it, and Close; Esc closes it and ↵ goes to it. Mounted once; `peek` fills it.
 */
export function QuickView() {
  const target = useQuickViewTarget();
  // An agent's frame is the Agents list's, which holds its live row.
  if (!target || target.kind === "agent") return null;
  return target.kind === "tile" ? (
    <QuickViewSheet key={target.key} target={target} {...tileSubject(target)} />
  ) : (
    <FileSheet key={`${target.org}/${target.team}:${target.path}`} file={target} />
  );
}

/** What the sheet shows of a thing: its name, a line under it, and its body. */
interface Subject {
  name: string;
  detail: string;
  /** The tile key it opens as, for its tab's icon; null when no tile can hold it. */
  tileKey: string | null;
  body: ReactNode;
}

/** A file, as its tile draws it, read-only, named by its path in its team. */
function FileSheet({ file }: { file: QuickViewFile }) {
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === file.org)?.org_root);
  const teamContentPath = orgRoot ? pathToTeamContentDirSync(orgRoot, file.team) : "";
  const shownPath = file.path.startsWith(`${teamContentPath}/`)
    ? file.path.slice(teamContentPath.length + 1)
    : file.path;
  return (
    <QuickViewSheet
      target={file}
      // Its Files row, when one shows it: the arrow points there.
      anchor={queryShown<HTMLElement>(`[data-filepath="${CSS.escape(file.path)}"]`)}
      name={basename(file.path)}
      detail={shownPath}
      tileKey={fileTileKeyOf(buildTeamKey(file.org, file.team), file.path)}
      body={teamContentPath && <FileBody file={file} teamContentPath={teamContentPath} />}
    />
  );
}

/** A built-in, drawn by its tile body (`tileBodyKinds`), as it shows in a tile. */
function tileSubject(tile: QuickViewTile): Subject {
  return {
    name: tile.label,
    detail: "Built-in",
    tileKey: tile.key,
    body: <TileBody tile={tile} />,
  };
}

/** A file or a built-in in the frame: Open (or Go to tile) puts it in the focused group. */
function QuickViewSheet({
  target,
  name,
  detail,
  tileKey,
  body,
  anchor,
}: Subject & { target: QuickViewFile | QuickViewTile; anchor?: HTMLElement | null }) {
  const full = useQuickViewFull();
  // Already in a tile: going there brings it forward rather than opening it.
  const open = quickViewTargetHeld(target) === true;
  const face = tileKey ? tabFaceOfKey(tileKey) : null;
  const Icon = KIND_ICONS[face?.kind ?? "file"];
  const primary = open ? "Go to tile" : "Open";
  return (
    <QuickViewFrame
      anchor={anchor}
      name={name}
      detail={detail}
      icon={face?.icon ?? <Icon size={16} className="shrink-0 text-muted-foreground" />}
      pill="Preview"
      primary={primary}
      onPrimary={() => openQuickView()}
      note={
        full ? (
          <span role="alert" className="text-foreground">
            Every group is full. Close a tab to open it.
          </span>
        ) : open ? (
          "Go to tile brings its tile forward"
        ) : (
          "Open puts it in a tile in the focused group"
        )
      }
    >
      {body}
    </QuickViewFrame>
  );
}

/**
 * The quick view's frame, the same for every kind of thing it shows: a sheet beside the left
 * column, focused when it opens, with a header (its icon, name and a line under it, `actions`, an
 * optional pill, the primary button and Close) over its body, and a footer naming the keys. ↵ on
 * the sheet runs the primary, Esc anywhere not taken closes it, and a press outside closes it (a
 * peek trigger decides for itself). Its host renders it while the store's target is its thing.
 */
export function QuickViewFrame({
  name,
  label = `Quick view of ${name}`,
  detail,
  icon,
  banner,
  actions,
  pill,
  primary,
  onPrimary,
  note,
  onClose = closeQuickView,
  keepEscape,
  frameRef,
  testId = "quick-view",
  frameAttrs,
  className,
  anchor,
  children,
}: {
  name: string;
  /** Its accessible name; default "Quick view of ‹name›". */
  label?: string;
  detail: ReactNode;
  icon: ReactNode;
  /** A line above the header (an agent's question). */
  banner?: ReactNode;
  /** Controls of its own in the header, before the pill (an agent's Chat | CLI switch). */
  actions?: ReactNode;
  pill?: string;
  /** The primary button's label; ↵ runs it too. */
  primary: string;
  onPrimary: () => void;
  /** The footer's line before the keys. */
  note?: ReactNode;
  /** Closes it: default the store's, for a host that keeps no state of its own. `restoreFocus`
   *  is true for Esc, ⌘W and Close, false for a press outside. */
  onClose?: (restoreFocus: boolean) => void;
  /** True when this Esc belongs to what has focus inside (a draft, a terminal), not the frame. */
  keepEscape?: (frame: HTMLElement) => boolean;
  /** The frame's element, for a body that moves focus within it or listens on it. */
  frameRef?: RefObject<HTMLDivElement | null>;
  testId?: string;
  /** More attributes on the frame (a terminal popup's marker). */
  frameAttrs?: Record<string, string | undefined>;
  /** The frame's own look on top of the shared one (an agent keeps its overlay surface). */
  className?: string;
  /** The row it was opened from: an arrow on the frame's edge points at it, as in the mockup. */
  anchor?: HTMLElement | null;
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = frameRef ?? ownRef;
  const closeRef = useRef(onClose);
  const keepRef = useRef(keepEscape);
  useLayoutEffect(() => {
    closeRef.current = onClose;
    keepRef.current = keepEscape;
  });
  // Placed once, when it opens: beside the column as it is then.
  const [left] = useState(besideLeftColumn);
  // The arrow's height: the row's middle, kept inside the frame's corners.
  const [arrowTop] = useState(() => {
    const row = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
    return row && row.height > 0 ? Math.max(24, row.top + row.height / 2 - 6) : null;
  });

  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [ref]);

  // A press anywhere else closes it, as the agent popover does; a peek trigger decides itself.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (!at || ref.current?.contains(at) || at.closest(`[${QUICK_VIEW_TRIGGER_ATTR}]`)) return;
      closeRef.current(false);
    };
    // A body that takes Esc for itself (a terminal) marks it handled, or says so (`keepEscape`);
    // an Esc that ends an IME composition belongs to the composition.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const frame = ref.current;
      if (frame && keepRef.current?.(frame)) return;
      e.preventDefault();
      closeRef.current(true);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [ref]);

  return (
    <ScopedPortal container={document.body}>
      {arrowTop !== null && (
        <span
          aria-hidden
          data-testid="quick-view-arrow"
          className="pointer-events-none fixed z-[61] size-3 rotate-45 border-b border-l border-border bg-background"
          style={{ left: left - 6, top: arrowTop }}
        />
      )}
      <div
        ref={ref}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        data-testid={testId}
        // A row popup: ⌘W closes it, and while focus is inside only a few app shortcuts fire, so
        // none reaches the tiles behind it.
        {...{ [ROW_POPUP_ATTR]: "" }}
        {...frameAttrs}
        className={`fixed z-40 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl outline-none ${className ?? ""}`}
        style={{
          left,
          top: 12,
          bottom: 12,
          width: `min(${WIDTH}px, calc(100vw - ${left + 16}px))`,
        }}
        onKeyDown={(e) => {
          if (isCmdW(e)) {
            e.preventDefault();
            e.stopPropagation();
            closeRef.current(true);
            return;
          }
          // ↵ or ⌘↵ on the sheet itself runs the primary; a key inside the body is the body's.
          // ⌥↵ is kept for picking a group.
          if (e.key === "Enter" && !e.altKey && e.target === ref.current) {
            e.preventDefault();
            onPrimary();
          }
        }}
      >
        {banner}
        <div className="flex items-center gap-2 border-b border-border py-2 pr-2 pl-3.5">
          {icon}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold">{name}</div>
            <div
              className="truncate font-mono text-[11px] text-muted-foreground"
              title={typeof detail === "string" ? detail : undefined}
            >
              {detail}
            </div>
          </div>
          {actions}
          {pill && (
            <span className="rounded-full border border-border px-1.5 text-[10.5px] leading-[17px] font-semibold text-muted-foreground">
              {pill}
            </span>
          )}
          <Button size="sm" onClick={onPrimary}>
            {primary}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close (Esc)"
            title="Close · Esc"
            onClick={() => closeRef.current(true)}
          >
            <X />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
        <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-[11.5px] text-muted-foreground">
          {typeof note === "string" ? <span>{note}</span> : note}
          <span className="ml-auto">
            <Kbd>{formatKeystrokeDisplay("Enter")}</Kbd> {primary} · <Kbd>Esc</Kbd> Close
          </span>
        </div>
      </div>
    </ScopedPortal>
  );
}

/** The file as its tile draws it, read-only: the tiles' own per-type viewers. */
function FileBody({ file, teamContentPath }: { file: QuickViewFile; teamContentPath: string }) {
  const common = {
    filePath: file.path,
    hostTeamKey: buildTeamKey(file.org, file.team),
    teamContentPath,
  };
  if (getViewerFileType(file.path) === "excalidraw") {
    return <ExcalidrawViewer {...common} readOnly />;
  }
  return renderViewer(common, file.hash ? { pendingHash: file.hash } : {});
}

const noLoadingReport = () => {};

/** A built-in as its tile draws it, placed in the team on screen. */
function TileBody({ tile }: { tile: QuickViewTile }) {
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === s.activeOrgSlug)?.org_root);
  const org = useOrgStore((s) => s.activeOrgSlug);
  const teamName = useOrgStore((s) => s.activeTeamName);
  const team = org && teamName ? { org, team: teamName } : null;
  const kind = tileBodyKinds.find((k) => k.matches(tile.key));
  if (!kind || !orgRoot) return null;
  return (
    <kind.Body
      tileKey={tile.key}
      context={{ visible: true, reportLoading: noLoadingReport }}
      place={{ orgRoot, team }}
    />
  );
}

/** How long a peeked thing's tile keeps its outline. */
const OUTLINE_MS = 1200;

/**
 * While the quick view shows a thing a tile here already holds, that tile's group gets a brief
 * outline, so "Go to tile" has a place to point at. One overlay for every surface that peeks: it
 * follows the store's target (`usePeekedTileKey`), not any one list.
 */
export function PeekedTileOutline() {
  const key = usePeekedTileKey();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outline = ref.current;
    if (!outline) return;
    const scope = getActiveTeamKey();
    const cell = key && scope ? onScreenCellHolding(scope, key) : null;
    const group = cell ? queryShown(`[data-tile-cell="${CSS.escape(cell)}"]`) : null;
    if (!group) {
      outline.style.opacity = "0";
      return;
    }
    const box = group.getBoundingClientRect();
    Object.assign(outline.style, {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      opacity: "1",
    });
    const fade = setTimeout(() => (outline.style.opacity = "0"), OUTLINE_MS);
    return () => clearTimeout(fade);
  }, [key]);
  return (
    <ScopedPortal container={document.body}>
      <div
        ref={ref}
        aria-hidden
        data-testid="peeked-tile-outline"
        className="pointer-events-none fixed z-30 rounded-lg ring-2 ring-ring transition-opacity duration-300"
        style={{ opacity: 0 }}
      />
    </ScopedPortal>
  );
}
