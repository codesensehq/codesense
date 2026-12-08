// SPDX-License-Identifier: MIT
/**
 * A shell tile tab whose session no workspace holds any more (its shell exited and its tab was
 * dropped, or it was ended elsewhere): the tab stays in its tile, so the body says so with the
 * ended bar's Restart and Close, not a blank body under a tab named by its session id.
 *
 * Restart starts a new shell in the same tile and slot, named as the ended one was and in its
 * folder and workspace when a layout listed it earlier in this run; otherwise in the team's
 * starting workspace's own folder (after an app restart nothing remembers the ended shell).
 */
import { useEffect, useState } from "react";

import { rememberedShellOf } from "@/features/viewer/lib/tab-names-by-session";
import { openNewShellInTile } from "@/features/viewer/lib/tile-new-shell";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { closeTab, moveTab, tabsOf } from "@/shared/tiling/tile-tabs";

import { TerminalEndedBar } from "./terminal-ended-bar";

/** How long a tab's session may be unknown before the body calls it gone: a terminal that was just
 *  moved into a tile is homed in the same step, but a layout push can trail it. */
export const GONE_AFTER_MS = 1500;

/** Whether the shell tab `tabId` has had no home in a hydrated terminal layout for
 *  `GONE_AFTER_MS`, so its body should say it ended. */
export function useShellGone(tabId: string, homed: boolean): boolean {
  const hydrated = useViewerStore((s) => s.terminalLayout?.hydrated === true);
  const [goneTab, setGoneTab] = useState<string | null>(null);
  const absent = hydrated && !homed;
  useEffect(() => {
    if (!absent) return;
    const timer = setTimeout(() => setGoneTab(tabId), GONE_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setGoneTab(null);
    };
  }, [absent, tabId]);
  return absent && goneTab === tabId;
}

/** The cell of `teamKey`'s tiles whose tabs hold `key`, or null. */
function cellHolding(teamKey: string, key: string): string | null {
  for (const [cell, tabs] of cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey))
    if (tabs.keys.includes(key)) return cell;
  return null;
}

/** Takes the tab `key` out of its cell, and its tile when that was its only tab. */
function dropTab(teamKey: string, cell: string, key: string): void {
  let emptied = false;
  useTileCellTabs.getState().update(teamKey, (cells) => {
    const closed = closeTab(cells, cell, key);
    emptied = closed.emptied;
    return closed.cells;
  });
  if (emptied)
    useViewerStore.getState().closeForegroundTile(teamKey, cell, { gesture: "tab.close" });
}

export function EndedShellBody({ teamKey, tabId }: { teamKey: string; tabId: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const close = () => {
    const cell = cellHolding(teamKey, tabId);
    if (cell) dropTab(teamKey, cell, tabId);
  };
  const restart = async () => {
    const cell = cellHolding(teamKey, tabId);
    if (!cell || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      // The new shell takes the ended tab's name, folder and workspace when they are known, and
      // its slot in the tile, in front.
      const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
      const before = tabsOf(cells(), cell).keys;
      const was = rememberedShellOf(tabId);
      const opened = await openNewShellInTile(teamKey, { cell }, was);
      const fresh = tabsOf(cells(), cell).keys.find((key) => !before.includes(key));
      if (!opened || !fresh) {
        setFailed(true);
      } else {
        const slot = before.indexOf(tabId);
        dropTab(teamKey, cell, tabId);
        if (slot >= 0)
          useTileCellTabs.getState().update(teamKey, (c) => moveTab(c, cell, fresh, slot));
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full w-full flex-col" data-testid="ended-shell-body">
      <div className="min-h-0 flex-1" />
      <TerminalEndedBar
        kind="session"
        outcome="ended"
        failedAction={failed ? "Restart" : null}
        busy={busy}
        detail={null}
        agent={null}
        focusToken={0}
        onRestart={() => void restart()}
        onClose={close}
      />
    </div>
  );
}
