// SPDX-License-Identifier: MIT
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ExcalidrawViewer } from "@/features/dashboard/components/excalidraw-viewer";
import { renderViewer } from "@/shared/lib/render-viewer";
import { basename } from "@/shared/lib/path";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { buildTeamKey } from "@/shared/lib/team-key";
import { getViewerFileType } from "@/shared/lib/viewer-file-type";
import { ScopedPortal } from "@/shared/lib/warm-scopes";
import { useOrgStore } from "@/shared/stores/org-store";

import {
  QUICK_VIEW_TRIGGER_ATTR,
  closeQuickView,
  openQuickView,
  quickViewTargetHeld,
  useQuickViewFull,
  useQuickViewTarget,
  type QuickViewFile,
} from "../lib/quick-view-store";
import { fileTileKeyOf } from "../lib/tile-key-actions";
import { KIND_ICONS } from "./tile-tab-bar";
import { tabFaceOfKey } from "./tile-tab-faces";

const GAP = 8;
const WIDTH = 620;
/** Where the view sits with no left column on screen. */
const FALLBACK_LEFT = 264;

/** The view's left edge: just right of the left column, as the agent list's popover sits. */
function besideLeftColumn(): number {
  const column = document.querySelector('[data-slot-id="file-nav"]');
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
  if (!target) return null;
  return <QuickViewSheet key={`${target.org}/${target.team}:${target.path}`} file={target} />;
}

function QuickViewSheet({ file }: { file: QuickViewFile }) {
  const ref = useRef<HTMLDivElement>(null);
  // Placed once, when it opens: beside the column as it is then.
  const [left] = useState(besideLeftColumn);
  const full = useQuickViewFull();
  // Already in a tile: going there brings it forward rather than opening it.
  const open = quickViewTargetHeld(file) === true;
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === file.org)?.org_root);
  const teamKey = buildTeamKey(file.org, file.team);
  const key = fileTileKeyOf(teamKey, file.path);
  const face = key ? tabFaceOfKey(key) : null;
  const Icon = KIND_ICONS[face?.kind ?? "file"];
  const teamContentPath = orgRoot ? pathToTeamContentDirSync(orgRoot, file.team) : "";
  const shownPath = file.path.startsWith(`${teamContentPath}/`)
    ? file.path.slice(teamContentPath.length + 1)
    : file.path;

  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);

  // A press anywhere else closes it, as the agent popover does; a peek trigger decides itself.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (!at || ref.current?.contains(at) || at.closest(`[${QUICK_VIEW_TRIGGER_ATTR}]`)) return;
      closeQuickView();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      closeQuickView();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <ScopedPortal container={document.body}>
      <div
        ref={ref}
        role="dialog"
        aria-label={`Quick view of ${basename(file.path)}`}
        tabIndex={-1}
        data-testid="quick-view"
        className="fixed z-40 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl outline-none"
        style={{
          left,
          top: 12,
          bottom: 12,
          width: `min(${WIDTH}px, calc(100vw - ${left + 16}px))`,
        }}
        onKeyDown={(e) => {
          // ↵ or ⌘↵ on the sheet itself goes to it; a key inside the body is the body's. ⌥↵ is
          // kept for picking a group.
          if (e.key === "Enter" && !e.altKey && e.target === ref.current) {
            e.preventDefault();
            openQuickView();
          }
        }}
      >
        <div className="flex items-center gap-2 border-b border-border py-2 pr-2 pl-3.5">
          {face?.icon ?? <Icon size={16} className="shrink-0 text-muted-foreground" />}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold">{basename(file.path)}</div>
            <div className="truncate font-mono text-[11px] text-muted-foreground" title={file.path}>
              {shownPath}
            </div>
          </div>
          <span className="rounded-full border border-border px-1.5 text-[10.5px] leading-[17px] font-semibold text-muted-foreground">
            Preview
          </span>
          <Button size="sm" onClick={() => openQuickView()}>
            {open ? "Go to tile" : "Open"}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close (Esc)"
            title="Close · Esc"
            onClick={() => closeQuickView()}
          >
            <X />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {teamContentPath && <FileBody file={file} teamContentPath={teamContentPath} />}
        </div>
        <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-[11.5px] text-muted-foreground">
          {full ? (
            <span role="alert" className="text-foreground">
              Every group is full. Close a tab to open it.
            </span>
          ) : (
            <span>
              {open
                ? "Go to tile brings its tile forward"
                : "Open puts it in a tile in the focused group"}
            </span>
          )}
          <span className="ml-auto">
            <Kbd>↵</Kbd> {open ? "Go to tile" : "Open"} · <Kbd>Esc</Kbd> Close · double-click a file
            opens it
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

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-border px-1 font-sans text-[11px]">{children}</kbd>;
}
