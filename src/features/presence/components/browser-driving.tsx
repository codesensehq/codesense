// SPDX-License-Identifier: MIT
/**
 * A Browser tab's address row while an agent drives it: the agent's face and "‹Name› is driving",
 * and **Take over**, which stops the agent's op at its next step (the person's own click or key in
 * the page does the same). Nothing shows while no agent is acting in the tab.
 *
 * An agent drives the tab while its op runs (its last step started and has not finished) and for a
 * moment after, as its pointer does.
 */
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { useAgentSessions } from "@/features/viewer/hooks/use-agent-sessions";
import { browserTakeOver } from "@/tauri/commands";

import { presenceItemOf, type PresenceRow } from "../lib/presence-item";
import type { AgentPresence, PresenceBySession } from "../lib/presence-model";
import { usePresenceStore } from "../lib/presence-store";

/** How long after its last step an agent still shows as driving, as its pointer stays. */
const DRIVING_MS = 2_000;
const TICK_MS = 500;
const FACE_PX = 14;

/** The agent driving `tile` at `now`, if any: the one that acted there last. */
export function driverOf(
  bySession: PresenceBySession,
  tile: string,
  now: number,
): AgentPresence | null {
  let driver: AgentPresence | null = null;
  for (const p of Object.values(bySession)) {
    if (p.tile !== tile) continue;
    const running = p.log[p.log.length - 1]?.phase === "started";
    if (!running && now - p.at >= DRIVING_MS) continue;
    if (!driver || p.at > driver.at) driver = p;
  }
  return driver;
}

export function BrowserDriving({ tile }: { tile: string }) {
  const bySession = usePresenceStore((s) => s.bySession);
  const { sessions } = useAgentSessions();
  const [now, setNow] = useState(() => Date.now());
  const acting = useMemo(
    () => Object.values(bySession).some((p) => p.tile === tile),
    [bySession, tile],
  );
  useEffect(() => {
    if (!acting) return;
    const tick = () => setNow(Date.now());
    // At once on a new step, then while the agent acts: a driver stops between events.
    const first = window.setTimeout(tick, 0);
    const every = window.setInterval(tick, TICK_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [acting, bySession]);
  const driver = driverOf(bySession, tile, now);
  if (!driver) return null;
  const rows: readonly PresenceRow[] = sessions ?? [];
  const row =
    rows.find((r) => r.sessionId === driver.session) ?? rows.find((r) => r.handle === driver.agent);
  const item = row ? presenceItemOf({ row, presence: driver }) : null;
  const name = item?.persona.name ?? driver.agent;
  return (
    <span className="flex items-center gap-1.5 text-xs" data-browser-driving={driver.session}>
      {item && <AgentFaceView face={item.persona.face} size={FACE_PX} />}
      <span className="truncate">{name} is driving</span>
      <Button type="button" size="xs" variant="outline" onClick={() => void browserTakeOver(tile)}>
        Take over
      </Button>
    </span>
  );
}
