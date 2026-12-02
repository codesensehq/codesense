// SPDX-License-Identifier: MIT
/**
 * The tile body of an agent whose machine is offline: its last lines greyed, "‹machine› is
 * offline. It may still be running there." with Retry (reconnect the machine) and Machine
 * settings (Machines, with that machine's row picked). The tile keeps its place; the ⋯ keeps
 * Stop… dimmed with the machine's reason (`stopItemRule`).
 */
import { useState } from "react";

import { connectMachineFor } from "@/features/machines/lib/machine-actions";
import { openMachines } from "@/features/shell/machines-virtual-tab";
import { getErrorMessage } from "@/shared/lib/error-message";
import { MARK_WORDS } from "@/shared/lib/status-mark";

import { useTerminalLastLines } from "../lib/agent-last-lines";
import { offlineCaption, offlineHeadline } from "../lib/tile-problems";
import { TileProblemButton, TileProblemFrame, TileProblemLastLines } from "./tile-problem-frame";

export interface AgentOfflineBodyProps {
  agent: string;
  machine: string;
  lastLines: readonly string[] | null;
  retrying: boolean;
  /** Unset when there is no machine to reconnect. */
  onRetry?: () => void;
  onMachineSettings(): void;
  /** Why the last Retry failed. */
  error?: string | null;
}

export function AgentOfflineBody({
  agent,
  machine,
  lastLines,
  retrying,
  onRetry,
  onMachineSettings,
  error = null,
}: AgentOfflineBodyProps) {
  return (
    <TileProblemFrame
      kind="agent-offline"
      headline={offlineCaption(agent, machine)}
      mark="offline"
      markLabel={MARK_WORDS.offline}
      actions={
        <>
          {onRetry && (
            <TileProblemButton primary dimmed={retrying || undefined} onClick={onRetry}>
              {retrying ? "Retrying…" : "Retry"}
            </TileProblemButton>
          )}
          <TileProblemButton primary={!onRetry} onClick={onMachineSettings}>
            Machine settings
          </TileProblemButton>
        </>
      }
    >
      {lastLines && lastLines.length > 0 && (
        <TileProblemLastLines lines={lastLines} testId="agent-offline-last-lines" greyed />
      )}
      <p data-testid="agent-offline-reason">{offlineHeadline(machine)}</p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </TileProblemFrame>
  );
}

/** The offline body of an agent running as `sessionId` on `machine`. */
export function AgentOfflineTile({
  agent,
  machine,
  machineId,
  sessionId,
}: {
  agent: string;
  machine: string;
  machineId: string | null;
  sessionId: string;
}) {
  const lastLines = useTerminalLastLines(sessionId || null);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const retry = machineId
    ? () => {
        setRetrying(true);
        setError(null);
        connectMachineFor(machineId)
          .catch((e: unknown) => setError(`Couldn't reach ${machine}: ${getErrorMessage(e)}`))
          .finally(() => setRetrying(false));
      }
    : undefined;
  return (
    <AgentOfflineBody
      agent={agent}
      machine={machine}
      lastLines={lastLines}
      retrying={retrying}
      onRetry={retry}
      onMachineSettings={() => openMachines(machineId ?? undefined)}
      error={error}
    />
  );
}
