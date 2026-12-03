// SPDX-License-Identifier: MIT
/**
 * Closing a workspace that was never saved asks first: Save (under the name in the field,
 * preselected), Discard (which says what it stops) or Cancel. One app-wide instance; it also
 * starts the named workspaces (`bootNamedWorkspaces`, nothing with tiles off).
 */
import { useEffect, useState } from "react";
import { create } from "zustand";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  agentsDiscardStops,
  namedWorkspaceNameTaken,
  renameNamedWorkspace,
  setCloseUnsavedPrompt,
  type CloseUnsavedChoice,
  type NamedWorkspaceAgent,
  type NamedWorkspaceRow,
} from "@/shared/stores/named-workspaces";

import { bootNamedWorkspaces, TERMINAL_AGENT } from "../lib/named-workspaces-app";

interface PromptState {
  row: NamedWorkspaceRow | null;
  resolve: ((choice: CloseUnsavedChoice) => void) | null;
}

const usePrompt = create<PromptState>(() => ({ row: null, resolve: null }));

function settle(choice: CloseUnsavedChoice): void {
  const { resolve } = usePrompt.getState();
  usePrompt.setState({ row: null, resolve: null });
  resolve?.(choice);
}

function ask(row: NamedWorkspaceRow): Promise<CloseUnsavedChoice> {
  // A second close supersedes an open prompt; the first reads as cancelled.
  settle("cancel");
  return new Promise((resolve) => usePrompt.setState({ row, resolve }));
}

/** What Discard stops, as words: "stops Pip and 1 terminal", or that it stops nothing. */
export function discardStopsText(agents: readonly NamedWorkspaceAgent[]): string {
  const named = agents
    .filter((a) => a.agentKey !== TERMINAL_AGENT)
    .map((a) => a.name ?? a.agentKey);
  const terminals = agents.length - named.length;
  const parts = [
    ...named,
    ...(terminals > 0 ? [`${terminals} terminal${terminals === 1 ? "" : "s"}`] : []),
  ];
  if (parts.length === 0) return "Discard stops nothing; agents opened here keep running.";
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `Discard stops ${list}.`;
}

export function CloseUnsavedWorkspaceDialog() {
  const row = usePrompt((s) => s.row);
  useEffect(() => {
    setCloseUnsavedPrompt(ask);
    void bootNamedWorkspaces();
  }, []);
  return (
    <AlertDialog open={row !== null} onOpenChange={(open) => !open && settle("cancel")}>
      {row && <PromptBody key={row.id} row={row} />}
    </AlertDialog>
  );
}

function PromptBody({ row }: { row: NamedWorkspaceRow }) {
  const [name, setName] = useState(row.name);
  const [failure, setFailure] = useState<string | null>(null);
  const trimmed = name.trim();
  const taken = trimmed !== "" && namedWorkspaceNameTaken(trimmed, row.id);
  const error = taken ? `A workspace called ${trimmed} already exists` : failure;
  const canSave = trimmed !== "" && !taken;
  const save = async () => {
    if (!canSave) return;
    try {
      await renameNamedWorkspace(row.id, trimmed);
      settle("save");
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <AlertDialogContent data-testid="close-unsaved-workspace">
      <AlertDialogHeader>
        <AlertDialogTitle>{`Save “${row.name}” before closing?`}</AlertDialogTitle>
        <AlertDialogDescription>
          {`Saved, it reopens with its agents. ${discardStopsText(agentsDiscardStops(row))}`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Name
          <Input
            autoFocus
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "close-unsaved-error" : undefined}
            className={error ? "border-destructive focus-visible:ring-destructive" : undefined}
            value={name}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setName(e.target.value);
              setFailure(null);
            }}
          />
        </label>
        {error && (
          <p id="close-unsaved-error" role="alert" className="mt-1 text-xs text-destructive">
            {error}
          </p>
        )}
      </form>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <Button variant="destructive" onClick={() => settle("discard")}>
          Discard
        </Button>
        <Button disabled={!canSave} onClick={() => void save()}>
          Save
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
