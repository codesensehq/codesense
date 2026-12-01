// SPDX-License-Identifier: MIT
/**
 * An agent cell's permission asks, in the chat of its shown agent tab: one card per ask the
 * cell's agents carry (each session's `askBySession` entry, from its `PermissionRequest`
 * hook), oldest first, the rest behind "+N more ▾". A card mirrors the runtime's own choices and,
 * before Allow, shows what the agent wants to change (the kit's `permissionPeek` decides what);
 * a choice writes its keystroke to the agent's PTY, as typing it in the CLI would. An ask that
 * clears while its card is on screen resolves in place with what its clearing hook says.
 *
 * Nothing here renders with the tiles flag off: the chat is as it was, "Input needed" included.
 */
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { permissionPeek } from "@/features/inbox/lib/chat-core";
import { formatClock } from "@/features/inbox/model";
import { logger } from "@/shared/lib/logger";
import type { PermissionAsk, PermissionAskChoice } from "@/shared/lib/permission-ask";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tileKindOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { activateTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { writePty } from "@/tauri/commands";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { handleOfAgentKey } from "../lib/session-of-agent-key";
import { chooseAgentTileView } from "../stores/agent-tile-view";
import { agentTileSession } from "./agent-tile-body";

const NO_KEYS: readonly string[] = [];

/** Whether the tiles flag is on this session: false until its boot value is read. */
function useTilesOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void tilesEnabled().then((enabled) => live && setOn(enabled));
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/** The agent tab keys of the cell that shows `tileKey`, or none when another tab shows there. A
 *  tile no cell lists holds one tab, its own. */
function useCellAgentKeys(tileKey: string, teamKey: string | null): readonly string[] {
  return useTileCellTabs(
    useShallow((s) => {
      if (!teamKey) return NO_KEYS;
      const cells = cellsOfTeam(s.byTeam, teamKey);
      const cell = cellHoldingTab(cells, tileKey) ?? tileKey;
      const tabs = tabsOf(cells, cell);
      return tabs.active === tileKey ? tabs.keys.filter((k) => tileKindOf(k) === "agent") : NO_KEYS;
    }),
  );
}

/** Each key's running session, or "" for none (`agentTileSession`, kept current). */
function useSessionsOfKeys(keys: readonly string[]): readonly string[] {
  return useInboxSessionsStore(useShallow(() => keys.map((key) => agentTileSession(key) ?? "")));
}

/**
 * The chat slot of the agent tab `tileKey` in `teamKey`'s tiles: its cell's permission stack, or
 * null with the flag off, with another tab shown in its cell, or with no ask, open or cleared,
 * among the cell's agents. It changes only as that turns, so a card answered re-renders only
 * the stack.
 */
export function usePermissionStackSlot(tileKey: string, teamKey: string | null): ReactNode {
  const on = useTilesOn();
  const keys = useCellAgentKeys(tileKey, teamKey);
  const sessions = useSessionsOfKeys(keys);
  const any = useAgentStateStore((s) => sessions.some((id) => !!id && !!s.askBySession[id]));
  return useMemo(
    () =>
      on && any && teamKey ? (
        <PermissionStack teamKey={teamKey} keys={keys} sessions={sessions} />
      ) : null,
    [on, any, teamKey, keys, sessions],
  );
}

interface AskEntry {
  key: string;
  sessionId: string;
  name: string;
  ask: PermissionAsk;
}

const askId = (sessionId: string, ask: PermissionAsk) => `${sessionId}:${ask.at_ms}`;

/** What an ask wants, as its card's line says it: the verb and its object. */
function askAction(ask: PermissionAsk): { verb: string; object: string | null } {
  if (ask.preview.kind === "diff" && ask.preview.path) {
    return { verb: ask.tool === "Write" ? "write" : "edit", object: ask.preview.path };
  }
  if (ask.preview.kind === "command") return { verb: "run", object: null };
  return { verb: `use ${ask.tool}`, object: null };
}

/** The ask's action in one short line: the file's name, or the command's first line. */
function shortAction(ask: PermissionAsk): string {
  const { verb, object } = askAction(ask);
  if (object) return `${verb} ${object.split("/").pop()}`;
  if (ask.preview.kind === "command") {
    const first = ask.preview.text.split("\n")[0];
    return `run ${first.length > 60 ? `${first.slice(0, 60)}…` : first}`;
  }
  return verb;
}

/** A resolved card's outcome: only what its clearing is known to say. */
function outcomeOf(by: string | undefined, here: boolean): string {
  if (here) return "Answered here";
  return by === "PostToolUse" ? "Allowed in its CLI" : "Answered in its CLI";
}

function PermissionStack({
  teamKey,
  keys,
  sessions,
}: {
  teamKey: string;
  keys: readonly string[];
  sessions: readonly string[];
}) {
  const names = useAgentListProjectionStore(
    useShallow((s) =>
      keys.map((key) => {
        const handle = handleOfAgentKey(key);
        const row = handle ? s.sessions?.find((r) => r.handle === handle) : undefined;
        const ref = tileRefOfKey(key);
        return row?.displayName || (ref?.kind === "agent" ? ref.name : key);
      }),
    ),
  );
  const asks = useAgentStateStore(
    useShallow((s) => sessions.map((id) => (id ? s.askBySession[id]?.ask : undefined))),
  );
  const cleared = useAgentStateStore(
    useShallow((s) => sessions.map((id) => (id ? s.askBySession[id]?.cleared : undefined))),
  );
  // Answered from a card here, by ask: the ask and when, for its resolved line.
  const [answered, setAnswered] = useState<
    Readonly<Record<string, { entry: AskEntry; atMs: number }>>
  >({});
  const [expanded, setExpanded] = useState(false);
  // An ask that clears from now on resolves in place; one that cleared before the stack showed
  // was never on screen here.
  const [shownAt] = useState(() => Date.now());

  const open: AskEntry[] = [];
  asks.forEach((ask, i) => {
    if (ask && sessions[i] && !answered[askId(sessions[i], ask)]) {
      open.push({ key: keys[i], sessionId: sessions[i], name: names[i], ask });
    }
  });
  open.sort((a, b) => a.ask.at_ms - b.ask.at_ms);

  const resolved: { id: string; entry: AskEntry; outcome: string; atMs: number }[] = [];
  // A newer ask of the same agent takes its resolved line's place.
  const superseded = (sessionId: string, ask: PermissionAsk) => {
    const at = sessions.indexOf(sessionId);
    const newest = Math.max(asks[at]?.at_ms ?? -Infinity, cleared[at]?.ask.at_ms ?? -Infinity);
    return newest > ask.at_ms;
  };
  for (const [id, { entry, atMs }] of Object.entries(answered)) {
    if (!superseded(entry.sessionId, entry.ask)) {
      resolved.push({ id, entry, outcome: outcomeOf(undefined, true), atMs });
    }
  }
  cleared.forEach((clear, i) => {
    if (!clear || !sessions[i] || clear.atMs < shownAt) return;
    const id = askId(sessions[i], clear.ask);
    // An agent that exited takes its card with it.
    if (answered[id] || clear.by === "exit" || superseded(sessions[i], clear.ask)) return;
    const entry = { key: keys[i], sessionId: sessions[i], name: names[i], ask: clear.ask };
    resolved.push({ id, entry, outcome: outcomeOf(clear.by, false), atMs: clear.atMs });
  });
  resolved.sort((a, b) => a.entry.ask.at_ms - b.entry.ask.at_ms);

  const answer = (entry: AskEntry, choice: PermissionAskChoice) => {
    const id = askId(entry.sessionId, entry.ask);
    const live = useAgentStateStore.getState().askBySession[entry.sessionId]?.ask;
    // An ask that already cleared takes no keystroke: the CLI has moved on.
    if (!live || live.at_ms !== entry.ask.at_ms) return;
    setAnswered((a) => ({ ...a, [id]: { entry, atMs: Date.now() } }));
    writePty(entry.sessionId, choice.keys).catch((e) =>
      logger.warn("tiles", `answering a permission ask failed: ${String(e)}`),
    );
  };

  const openCli = (entry: AskEntry) => {
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
    const cell = cellHoldingTab(cells, entry.key);
    if (cell) useTileCellTabs.getState().update(teamKey, (c) => activateTab(c, cell, entry.key));
    chooseAgentTileView(entry.key, entry.sessionId, "cli", "focus");
  };

  if (open.length === 0 && resolved.length === 0) return null;
  const [first, ...rest] = open;
  return (
    <div className="ibx-asks" data-testid="permission-stack">
      {first && (
        <AskCard
          entry={first}
          onAnswer={(c) => answer(first, c)}
          onOpenCli={() => openCli(first)}
        />
      )}
      {rest.length > 0 && (
        <button
          type="button"
          className="ibx-asks-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((x) => !x)}
        >
          +{rest.length} more: <b>{rest[0].name}</b> asks to {shortAction(rest[0].ask)} ▾
        </button>
      )}
      {expanded &&
        rest.map((entry) => (
          <AskCard
            key={askId(entry.sessionId, entry.ask)}
            entry={entry}
            onAnswer={(c) => answer(entry, c)}
            onOpenCli={() => openCli(entry)}
          />
        ))}
      {resolved.map(({ id, entry, outcome, atMs }) => (
        <div key={id} className="ibx-ask-done" role="status" data-testid="permission-resolved">
          {entry.name} asked to {shortAction(entry.ask)}. {outcome} · {formatClock(atMs)}
        </div>
      ))}
    </div>
  );
}

/** One ask: who asks to do what and when, the peek, then the runtime's choices. */
export function AskCard({
  entry,
  onAnswer,
  onOpenCli,
}: {
  entry: Pick<AskEntry, "name" | "ask">;
  onAnswer: (choice: PermissionAskChoice) => void;
  onOpenCli: () => void;
}) {
  const { name, ask } = entry;
  const peek = permissionPeek(ask);
  const { verb, object } = askAction(ask);
  const wants = peek.kind === "command" ? "run" : "change";
  return (
    <div
      role="group"
      className="ibx-ask"
      aria-label={`${name} asks to ${verb}`}
      data-testid="permission-card"
    >
      <div className="ibx-ask-head">
        <b>{name}</b> asks to {verb} {object && <code className="ibx-ask-path">{object}</code>}{" "}
        <span className="ibx-ask-time">· {formatClock(ask.at_ms)}</span>
      </div>
      {peek.kind !== "none" && (
        <div
          role="region"
          aria-label={`What ${name} wants to ${wants}`}
          className="ibx-ask-peek"
          tabIndex={0}
        >
          {peek.lines.map((line, i) => (
            <div
              key={i}
              className={
                peek.kind === "diff"
                  ? line.startsWith("-")
                    ? "ibx-ask-del"
                    : "ibx-ask-add"
                  : undefined
              }
            >
              {line}
            </div>
          ))}
          {peek.moreLines > 0 && <div className="ibx-ask-note">+{peek.moreLines} more lines</div>}
          {peek.kind === "command" && peek.cut && (
            <div className="ibx-ask-note">Cut at 400 characters</div>
          )}
        </div>
      )}
      <div className="ibx-ask-acts">
        {peek.allowOffered &&
          ask.choices.map((choice, i) => (
            <button
              key={choice.id}
              type="button"
              className={i === 0 ? "ibx-gobtn ibx-ask-pri" : "ibx-gobtn"}
              onClick={() => onAnswer(choice)}
            >
              {choice.label}
            </button>
          ))}
        <button type="button" className="ibx-gobtn" onClick={onOpenCli}>
          Open its CLI
        </button>
      </div>
    </div>
  );
}
