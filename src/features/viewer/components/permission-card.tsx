// SPDX-License-Identifier: MIT
/**
 * An agent cell's permission asks, in the chat of its shown agent tab: one card per ask the
 * cell's agents carry (each session's `askBySession` entry, from its `PermissionRequest`
 * hook), oldest first, the rest behind "+N more ▾". A card mirrors the runtime's own choices and,
 * before Allow, shows what the agent wants to change (the kit's `permissionPeek` decides what);
 * a choice writes its keystroke to the agent's PTY, as typing it in the CLI would. An ask that
 * clears while its card is on screen resolves in place with what cleared it: its clearing hook,
 * the person's own input to its CLI, or a card's answer. An ask the store holds (it came while
 * another was open, or names another CLI session) offers only "Open its CLI".
 *
 * Nothing here renders with the tiles flag off: the chat is as it was, "Input needed" included.
 */
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { permissionPeek } from "@/features/inbox/lib/chat-core";
import { formatClock } from "@/features/inbox/model";
import { logger } from "@/shared/lib/logger";
import type { AskHeld } from "@/shared/lib/agent-state";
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
  const any = useAgentStateStore((s) =>
    sessions.some((id) => !!id && !!(s.askBySession[id]?.ask || s.askBySession[id]?.cleared)),
  );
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
  held?: AskHeld;
}

const askId = (sessionId: string, ask: PermissionAsk) => `${sessionId}:${ask.at_ms}`;

/** What an ask wants, as its card's line says it: the verb and its object, with any hidden
 *  character in the path shown escaped (the peek's path). */
function askAction(ask: PermissionAsk): { verb: string; object: string | null } {
  const peek = permissionPeek(ask);
  if (ask.preview.kind === "diff" && peek.path) {
    return { verb: ask.tool === "Write" ? "write" : "edit", object: peek.path };
  }
  if (ask.preview.kind === "command") return { verb: "run", object: null };
  return { verb: `use ${ask.tool}`, object: null };
}

/** The ask's action in one short line: the file's name, or the command's first line. */
function shortAction(ask: PermissionAsk): string {
  const { verb, object } = askAction(ask);
  if (object) return `${verb} ${object.split("/").pop()}`;
  const first = permissionPeek(ask).lines[0];
  if (ask.preview.kind === "command" && first !== undefined) {
    return `run ${first.length > 60 ? `${first.slice(0, 60)}…` : first}`;
  }
  return verb;
}

/** A resolved card's outcome: only what its clearing is known to say. */
function outcomeOf(by: string, agent?: { by: string; choice: string }): string {
  if (agent) return `Answered by ${agent.by} · ${agent.choice}`;
  if (by === "here") return "Answered here";
  return by === "PostToolUse" ? "Allowed in its CLI" : "Answered in its CLI";
}

/** Why a held ask is answered only in its CLI. */
const HELD_NOTE: Readonly<Record<AskHeld, string>> = {
  replaced:
    "Another ask came before the last was answered, so this one is answered only in its CLI.",
  "other-session":
    "This ask doesn't name the CLI session this tab is bound to, so it is answered only in its CLI.",
};

/** Why the peek is not whole, when it is cut. */
/** Why an edit shown in part offers only "Open its CLI". */
const PART_NOTE = "Only part of the change shows here. Answer it in its CLI.";

const CUT_NOTE = {
  chars: "Cut at 400 characters",
  lines: "Cut at 4 lines",
  hidden: "Hidden characters are shown as [U+…]. Answer it in its CLI.",
} as const;

/** What an edit does beyond its diff: a Write's whole new file, or an edit of every match. */
function editNote(ask: PermissionAsk): string | null {
  const p = ask.preview;
  if (p.whole_file) return "Writes the whole file";
  if (!p.replace_all) return null;
  if (p.matches === undefined) return "Replaces every match";
  return p.matches === 1 ? "Replaces 1 match" : `Replaces all ${p.matches} matches`;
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
  const held = useAgentStateStore(
    useShallow((s) => sessions.map((id) => (id ? s.askBySession[id]?.held : undefined))),
  );
  const cleared = useAgentStateStore(
    useShallow((s) => sessions.map((id) => (id ? s.askBySession[id]?.cleared : undefined))),
  );
  // Asks a card answered whose keystroke failed to write and that could not be shown live again
  // (another came meanwhile), by ask: the ask and when, for its line.
  const [failed, setFailed] = useState<Readonly<Record<string, { entry: AskEntry; atMs: number }>>>(
    {},
  );
  const [expanded, setExpanded] = useState(false);
  // An ask that clears from now on resolves in place; one that cleared before the stack showed
  // was never on screen here.
  const [shownAt] = useState(() => Date.now());

  const open: AskEntry[] = [];
  asks.forEach((ask, i) => {
    if (ask && sessions[i]) {
      open.push({ key: keys[i], sessionId: sessions[i], name: names[i], ask, held: held[i] });
    }
  });
  open.sort((a, b) => a.ask.at_ms - b.ask.at_ms);

  const resolved: {
    id: string;
    entry: AskEntry;
    outcome: string;
    atMs: number;
    failed: boolean;
  }[] = [];
  // A newer ask of the same agent takes its resolved line's place.
  const superseded = (sessionId: string, ask: PermissionAsk) => {
    const at = sessions.indexOf(sessionId);
    const newest = Math.max(asks[at]?.at_ms ?? -Infinity, cleared[at]?.ask.at_ms ?? -Infinity);
    return newest > ask.at_ms;
  };
  // A failed answer's line stays until a newer ask of its agent clears.
  for (const [id, { entry, atMs }] of Object.entries(failed)) {
    const at = sessions.indexOf(entry.sessionId);
    if (at >= 0 && (cleared[at]?.ask.at_ms ?? -Infinity) <= entry.ask.at_ms) {
      resolved.push({ id, entry, outcome: "Couldn't answer — open its CLI", atMs, failed: true });
    }
  }
  cleared.forEach((clear, i) => {
    if (!clear || !sessions[i] || clear.atMs < shownAt) return;
    const id = askId(sessions[i], clear.ask);
    // An agent that exited takes its card with it.
    if (failed[id] || clear.by === "exit" || superseded(sessions[i], clear.ask)) return;
    const entry = { key: keys[i], sessionId: sessions[i], name: names[i], ask: clear.ask };
    resolved.push({
      id,
      entry,
      outcome: outcomeOf(clear.by, clear.agent),
      atMs: clear.atMs,
      failed: false,
    });
  });
  resolved.sort((a, b) => a.entry.ask.at_ms - b.entry.ask.at_ms);

  const answer = (entry: AskEntry, choice: PermissionAskChoice) => {
    const { sessionId, ask } = entry;
    const carried = useAgentStateStore.getState().askBySession[sessionId];
    // An ask that already cleared, or one held, takes no keystroke: the CLI has moved on, or the
    // card can't vouch for what it answers.
    if (!carried?.ask || carried.ask.at_ms !== ask.at_ms || carried.held) return;
    const { recordAsk } = useAgentStateStore.getState();
    recordAsk(sessionId, { kind: "answered", askAt: ask.at_ms });
    writePty(sessionId, choice.keys).catch((e) => {
      logger.warn("tiles", `answering a permission ask failed: ${String(e)}`);
      // The keystroke never reached the CLI: show the card live again, or say it couldn't answer.
      recordAsk(sessionId, { kind: "answer-failed", askAt: ask.at_ms });
      const now = useAgentStateStore.getState().askBySession[sessionId];
      if (now?.ask?.at_ms !== ask.at_ms) {
        setFailed((f) => ({ ...f, [askId(sessionId, ask)]: { entry, atMs: Date.now() } }));
      }
    });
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
        // Keyed by ask, so the next one mounts afresh: unarmed, and with no button focused.
        <AskCard
          key={askId(first.sessionId, first.ask)}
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
        rest.map((entry, i) => (
          <AskCard
            key={askId(entry.sessionId, entry.ask)}
            entry={entry}
            position={i + 1}
            onAnswer={(c) => answer(entry, c)}
            onOpenCli={() => openCli(entry)}
          />
        ))}
      {resolved.map(({ id, entry, outcome, atMs, failed: unwritten }) => (
        <div key={id} className="ibx-ask-done" role="status" data-testid="permission-resolved">
          {entry.name} asked to {shortAction(entry.ask)}. {outcome} · {formatClock(atMs)}
          {unwritten && (
            <>
              {" "}
              <button type="button" className="ibx-gobtn" onClick={() => openCli(entry)}>
                Open its CLI
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/** How long a card shows before its choices take a click or a key: a click or Enter meant for
 *  the card before it answers nothing. */
export const ASK_ARM_MS = 500;

/** One ask: who asks to do what and when, the peek, then the runtime's choices (none for an ask
 *  held, with why), armed {@link ASK_ARM_MS} after it mounts or moves to another `position` in
 *  the list: a card that shifts up into an answered card's spot takes no click meant for it. */
export function AskCard({
  entry,
  position = 0,
  onAnswer,
  onOpenCli,
}: {
  entry: Pick<AskEntry, "name" | "ask" | "held">;
  position?: number;
  onAnswer: (choice: PermissionAskChoice) => void;
  onOpenCli: () => void;
}) {
  const { name, ask, held } = entry;
  const peek = permissionPeek(ask);
  const { verb, object } = askAction(ask);
  const wants = peek.kind === "command" ? "run" : "change";
  const note = peek.kind === "diff" ? editNote(ask) : null;
  // Armed only for the position it armed at, so a move disarms in the same render.
  const [armedAt, setArmedAt] = useState<number | null>(null);
  const armed = armedAt === position;
  useEffect(() => {
    const timer = setTimeout(() => setArmedAt(position), ASK_ARM_MS);
    return () => clearTimeout(timer);
  }, [position]);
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
          {note && <div className="ibx-ask-note">{note}</div>}
          {peek.cutBy && <div className="ibx-ask-note">{CUT_NOTE[peek.cutBy]}</div>}
          {peek.kind === "diff" && !peek.cutBy && (peek.moreLines > 0 || peek.cut) && (
            <div className="ibx-ask-note">{PART_NOTE}</div>
          )}
        </div>
      )}
      {held && <div className="ibx-ask-note">{HELD_NOTE[held]}</div>}
      <div className="ibx-ask-acts">
        {peek.allowOffered &&
          !held &&
          ask.choices.map((choice, i) => (
            <button
              key={choice.id}
              type="button"
              className={i === 0 ? "ibx-gobtn ibx-ask-pri" : "ibx-gobtn"}
              disabled={!armed}
              onClick={() => armed && onAnswer(choice)}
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
