// SPDX-License-Identifier: MIT
/**
 * A tile's + New tab menu, with the tiles flag on: what can open as a tab here
 * (`useTileNewTabRows`), and under them where it goes, "Joins this tile as a tab". Agent… swaps
 * the rows for the agents to launch, with Back to return. A pick lands in this tile as its front,
 * focused tab and closes the menu (`onDone`). The up and down arrows move between the rows.
 *
 * The bar draws it in a dialog anchored to its + button (`TileTabBar`'s `newTabMenu`).
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, Lock } from "lucide-react";

import { useNewDocHost } from "@/features/dashboard/lib/new-doc-host";
import { NEW_PICKS } from "@/features/dashboard/lib/new-doc-types";
import { areaShowing, useSlotAreas } from "@/features/shell/slots/slot-areas";
import { workspaceKey } from "@/shared/lib/workspace-key";

import {
  NEW_GROUP_FOOTER,
  NEW_TAB_FOOTER,
  useNewTabAgents,
  useTileNewTabRows,
  type NewTabRow,
  type WorkspaceTileRows,
} from "@/features/viewer/lib/tile-new-tab-rows";

const ROW =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent";

/** The up and down arrows (and Home, End) move focus between the menu's buttons. */
function onArrows(e: KeyboardEvent<HTMLElement>) {
  const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const last = buttons.length - 1;
  const to: Record<string, number> = {
    ArrowDown: at < 0 || at === last ? 0 : at + 1,
    ArrowUp: at <= 0 ? last : at - 1,
    Home: 0,
    End: last,
  };
  const next = to[e.key];
  if (next === undefined) return;
  e.preventDefault();
  buttons[next]?.focus();
}

export function TileNewTabMenu({
  teamKey,
  scopeId = teamKey,
  cell,
  own,
  onDone,
}: {
  teamKey: string;
  /** The tree the tile is in: the team's, or a shown workspace's own. */
  scopeId?: string;
  cell: string;
  /** A workspace tile's: its terminal opens in the workspace, and the menu adds Party. */
  own?: WorkspaceTileRows;
  /** A pick was made: the menu closes. */
  onDone(): void;
}) {
  // The agents list, or the rows; back from the agents, focus returns to Agent….
  const [view, setView] = useState<"rows" | "agents" | "back">("rows");
  return (
    <div data-tile-new-tab-menu={cell} className="flex flex-col gap-0.5" onKeyDown={onArrows}>
      {view === "agents" ? (
        <AgentRows teamKey={teamKey} cell={cell} onBack={() => setView("back")} onDone={onDone} />
      ) : (
        <KindRows
          teamKey={teamKey}
          scopeId={scopeId}
          cell={cell}
          own={own}
          onAgents={() => setView("agents")}
          onDone={onDone}
          focusAgents={view === "back"}
        />
      )}
      <p className="mt-0.5 border-t border-border px-2 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">
        {NEW_TAB_FOOTER}
        <span className="block" data-new-group-footer="">
          {NEW_GROUP_FOOTER}
        </span>
      </p>
    </div>
  );
}

function KindRows({
  teamKey,
  scopeId,
  cell,
  own,
  onAgents,
  onDone,
  focusAgents,
}: {
  teamKey: string;
  scopeId: string;
  cell: string;
  own?: WorkspaceTileRows;
  onAgents(): void;
  onDone(): void;
  /** Focus Agent… on mount. */
  focusAgents: boolean;
}) {
  // A workspace tile an area shows opens Inbox and Notes into that area's own tree, as its joined
  // tiles' menus do, not into the team's.
  const area = own ? workspaceKey(teamKey, own.workspace) : null;
  const openScope = useSlotAreas((s) => (area && areaShowing(s, area) !== null ? area : scopeId));
  const rows = useTileNewTabRows(teamKey, cell, scopeId, own, openScope);
  // The team tree's New, first: what it creates opens in the file area, not in this tile.
  const host = useNewDocHost(teamKey);
  const target = scopeId === teamKey && host ? host.target() : null;
  const agentsRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusAgents) agentsRef.current?.focus();
  }, [focusAgents]);
  const pick = (row: NewTabRow, asNew = false) => {
    if (row.disabled) return;
    if (row.pick === "agents") return onAgents();
    if (asNew && row.pickNew) row.pickNew();
    else row.pick();
    onDone();
  };
  return (
    <>
      {host && target && (
        <div
          role="group"
          aria-label={`New in ${target.label}`}
          data-new-tab-group="new"
          className="mb-0.5 flex flex-col gap-0.5 border-b border-border pb-1"
        >
          <p className="flex items-center gap-1.5 px-2 pt-0.5 text-[11px] text-muted-foreground">
            {target.readOnly ? (
              <>
                <Lock size={11} aria-hidden /> {target.readOnly}
              </>
            ) : (
              <>New in {target.label}</>
            )}
          </p>
          {NEW_PICKS.map((p) => (
            <button
              key={p.id}
              type="button"
              data-new-tab-row={`New ${p.label}`}
              aria-disabled={target.readOnly ? true : undefined}
              title={target.readOnly ?? undefined}
              className={ROW}
              onClick={() => {
                if (target.readOnly) return;
                host.create(p, { dir: target.dir });
                onDone();
              }}
            >
              <p.icon size={14} className="flex-none text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{p.label}</span>
              {target.readOnly && <Lock size={11} className="text-muted-foreground" aria-hidden />}
            </button>
          ))}
        </div>
      )}
      <OpenAsTabRows rows={rows} agentsRef={agentsRef} pick={pick} />
    </>
  );
}

function OpenAsTabRows({
  rows,
  agentsRef,
  pick,
}: {
  rows: NewTabRow[];
  agentsRef: React.RefObject<HTMLButtonElement | null>;
  pick: (row: NewTabRow, asNew?: boolean) => void;
}) {
  return (
    <div role="group" aria-label="Open as a tab" className="flex flex-col gap-0.5">
      {rows.map((row) => (
        <button
          key={row.id ?? row.label}
          ref={row.pick === "agents" ? agentsRef : undefined}
          type="button"
          data-new-tab-row={row.label}
          aria-disabled={row.disabled ? true : undefined}
          title={row.disabled}
          aria-keyshortcuts={row.key?.aria}
          className={ROW}
          onClick={(e) => pick(row, e.altKey)}
        >
          {row.icon && <img src={row.icon} alt="" aria-hidden className="size-3.5 flex-shrink-0" />}
          <span className="flex min-w-0 flex-1 flex-col">
            <span>{row.label}</span>
            {row.sub && <span className="text-[11px] text-muted-foreground">{row.sub}</span>}
          </span>
          {row.key && (
            <span aria-hidden className="flex-shrink-0 text-[11px] text-muted-foreground">
              {row.key.display}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function AgentRows({
  teamKey,
  cell,
  onBack,
  onDone,
}: {
  teamKey: string;
  cell: string;
  onBack(): void;
  onDone(): void;
}) {
  const { agents, error } = useNewTabAgents(teamKey, cell);
  const firstRef = useRef<HTMLButtonElement>(null);
  // Focus follows into the list it swapped in.
  useEffect(() => firstRef.current?.focus(), []);
  return (
    <div role="group" aria-label="Agents" className="flex flex-col gap-0.5">
      <button ref={firstRef} type="button" className={ROW} onClick={onBack}>
        <ChevronLeft size={12} aria-hidden />
        Back
      </button>
      {agents.map((agent) => (
        <button
          key={agent.agentKey}
          type="button"
          className={ROW}
          onClick={() => {
            agent.pick();
            onDone();
          }}
        >
          <span className="min-w-0 flex-1 truncate">{agent.name}</span>
          {agent.place && (
            <span className="flex-shrink-0 text-[11px] text-muted-foreground">{agent.place}</span>
          )}
        </button>
      ))}
      {agents.length === 0 && !error && (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">No agents to launch.</p>
      )}
      {error && (
        <p role="alert" className="px-2 py-1.5 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
