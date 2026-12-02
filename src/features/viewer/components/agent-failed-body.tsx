// SPDX-License-Identifier: MIT
/**
 * A crashed agent's tile body: "‹agent› exited with an error", its last lines, why it stopped and
 * which lead was told when, with Ask ‹lead› first, then Restart, Open CLI and Close tile. With no
 * launching lead there is no told line and no Ask, and Restart leads. Close tile closes this tile
 * only: it stops, ends and launches nothing.
 */
import { MARK_WORDS } from "@/shared/lib/status-mark";

import { useAgentCrashFacts, type CrashLead } from "../lib/agent-crash-facts";
import { closeKeyInTiles } from "../lib/tile-key-actions";
import { crashActions, crashDoingNow, toldLine, type CrashActionId } from "../lib/tile-problems";
import { chooseAgentTileView } from "../stores/agent-tile-view";
import { TileProblemButton, TileProblemFrame, TileProblemLastLines } from "./tile-problem-frame";

export interface AgentFailedBodyProps {
  agent: string;
  reason: string;
  lead: Pick<CrashLead, "name" | "toldAtMs"> | null;
  lastLines: readonly string[] | null;
  onAsk(): void;
  onRestart(): void;
  onOpenCli(): void;
  onClose(): void;
}

export function AgentFailedBody({
  agent,
  reason,
  lead,
  lastLines,
  onAsk,
  onRestart,
  onOpenCli,
  onClose,
}: AgentFailedBodyProps) {
  const run: Record<CrashActionId, () => void> = {
    ask: onAsk,
    restart: onRestart,
    "open-cli": onOpenCli,
    close: onClose,
  };
  return (
    <TileProblemFrame
      kind="agent-failed"
      headline={crashDoingNow(agent)}
      mark="crashed"
      markLabel={MARK_WORDS.crashed}
      actions={crashActions(lead?.name ?? null).map((action) => (
        <TileProblemButton key={action.id} primary={action.primary} onClick={run[action.id]}>
          {action.label}
        </TileProblemButton>
      ))}
    >
      {lastLines && lastLines.length > 0 && (
        <TileProblemLastLines lines={lastLines} testId="agent-failed-last-lines" />
      )}
      <p data-testid="agent-failed-reason">{reason}</p>
      {lead && lead.toldAtMs !== null && (
        <p data-testid="agent-failed-told">{toldLine(lead.name, lead.toldAtMs)}</p>
      )}
    </TileProblemFrame>
  );
}

/** The crash body of the agent `tileKey` names, in `teamKey`'s tiles. `onShowCli` runs after
 *  Open CLI flips the tile, so its holder can show the terminal under it. */
export function AgentFailedTile({
  tileKey,
  teamKey,
  sessionId,
  onShowCli,
}: {
  tileKey: string;
  teamKey: string;
  sessionId: string;
  onShowCli?: () => void;
}) {
  const facts = useAgentCrashFacts(tileKey, sessionId);
  return (
    <AgentFailedBody
      agent={facts.agent}
      reason={facts.reason}
      lead={facts.lead}
      lastLines={facts.lastLines}
      onAsk={facts.ask}
      onRestart={facts.restart}
      onOpenCli={() => {
        chooseAgentTileView(tileKey, sessionId, "cli", "focus");
        onShowCli?.();
      }}
      onClose={() => closeKeyInTiles(teamKey, tileKey)}
    />
  );
}
