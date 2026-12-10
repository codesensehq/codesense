// SPDX-License-Identifier: MIT
/**
 * The left nav's three views under its switch. Each stays mounted once shown and the others hide
 * with CSS, so a switch is instant: no remount, no refetch, scroll and expansion kept. Agents and
 * Workspaces mount on first show, so their watchers start only when someone looks. Off (tiles
 * off, or not yet read) it is today's nav alone, in the same place, so turning on keeps it mounted.
 * The docs are an app: they open from a + menu or Help › CodeSense Help, not from the nav.
 */
import { useState, type ReactNode } from "react";

import type { LeftNavView } from "../lib/left-nav-view";
import { LeftNavToggle } from "./left-nav-toggle";
import { NavAgentsSection } from "./nav-agents-section";
import { WorkspacesList } from "./workspaces-list";

/** A view keeps room for its header and one row in a short nav. */
const PANE = "flex min-h-18 flex-1 flex-col";

export function LeftNavViews({
  on,
  teamKey,
  view,
  onChange,
  children,
}: {
  on: boolean;
  teamKey: string;
  view: LeftNavView;
  onChange: (view: LeftNavView) => void;
  /** The Context view: today's nav. */
  children: ReactNode;
}) {
  const [shown, setShown] = useState<ReadonlySet<LeftNavView>>(() => new Set([view]));
  if (!shown.has(view)) setShown(new Set([...shown, view]));
  return (
    <>
      {on && <LeftNavToggle teamKey={teamKey} view={view} onChange={onChange} />}
      {on && shown.has("agents") && (
        <div className={PANE} data-nav-pane="agents" hidden={view !== "agents"}>
          <NavAgentsSection teamKey={teamKey} />
        </div>
      )}
      <div className={PANE} data-nav-pane="context" hidden={on && view !== "context"}>
        {children}
      </div>
      {on && shown.has("workspaces") && (
        <div className={PANE} data-nav-pane="workspaces" hidden={view !== "workspaces"}>
          <WorkspacesList teamKey={teamKey} />
        </div>
      )}
    </>
  );
}
