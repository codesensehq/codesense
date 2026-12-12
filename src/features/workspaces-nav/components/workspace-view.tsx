// SPDX-License-Identifier: MIT
/**
 * The nav's workspace view, where launch lands: three headed sections, each folding on its own.
 * Open is the current workspace's tile groups; Files is the file list; Workspaces is the tree of
 * every workspace, the current one highlighted. As the app opens, Workspaces is unfolded and
 * the other two are folded.
 */
import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { CurrentWorkspaceTiles } from "./workspaces-list";
import { WorkspacesTree } from "./workspaces-tree";

export type WorkspaceSection = "open" | "files" | "workspaces";

/** Puts `host` (a node a portal renders into) inside this box while it is mounted, so what the
 *  portal holds moves here without mounting again. */
export function HostSlot({ host, className }: { host: HTMLElement; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.appendChild(host);
    return () => {
      if (host.parentNode === el) el.removeChild(host);
    };
  }, [host]);
  return <div ref={box} className={className} />;
}

export function WorkspaceView({
  teamKey,
  filesOpen,
  onFilesOpen,
  files,
}: {
  teamKey: string;
  filesOpen: boolean;
  onFilesOpen: (open: boolean) => void;
  /** The file list, shown while Files is unfolded. */
  files: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [workspaces, setWorkspaces] = useState(true);
  return (
    <div data-testid="workspace-view" className="flex min-h-0 flex-1 flex-col">
      <SectionHeader label="Open" open={open} onToggle={() => setOpen(!open)} />
      {open && (
        <div className="max-h-[40%] shrink-0 overflow-y-auto px-1.5">
          <CurrentWorkspaceTiles teamKey={teamKey} />
        </div>
      )}
      <SectionHeader label="Files" open={filesOpen} onToggle={() => onFilesOpen(!filesOpen)} />
      {filesOpen && files}
      <SectionHeader
        label="Workspaces"
        open={workspaces}
        onToggle={() => setWorkspaces(!workspaces)}
      />
      {workspaces && <WorkspacesTree teamKey={teamKey} />}
    </div>
  );
}

function SectionHeader({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      data-section={label.toLowerCase()}
      className="flex h-7 shrink-0 items-center gap-1 px-2 text-xs font-semibold text-muted-foreground hover:text-foreground"
      onClick={onToggle}
    >
      <ChevronRight
        size={12}
        aria-hidden
        className={cn("shrink-0 transition-transform", open && "rotate-90")}
      />
      {label}
    </button>
  );
}
