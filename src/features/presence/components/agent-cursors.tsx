// SPDX-License-Identifier: MIT
/**
 * Agents at work in the person's tiles (D53), drawn by the host from the presence store alone:
 *
 * - An agent driving a tile the person can see shows a small pointer with its face and name at
 *   the target's box, from the driver's steps. It moves at the driver's pace. Once the agent
 *   stops, waits or idles, the pointer stays parked where it was, quieter (dimmed, no bubble),
 *   so the person can always find it: an online agent's pointer never goes away. It goes only
 *   when the agent's session ends, or the person hides its face.
 * - An agent working in a tile behind another tab shows its face on that tab's pill. Clicking the
 *   pill is the person's own way to look.
 * - Once the pointer settles, a bubble beside it shows the agent's latest message to the person,
 *   so it can talk where it points. It never shows while the pointer moves (nobody chases moving
 *   text), stays inside the tile, and the agent's chat tab keeps the whole thread. A message the
 *   agent sends while parked keeps its pointer there a little longer, for the bubble.
 *
 * Nothing here moves the person: it takes no focus and no pointer input, scrolls nothing and
 * switches no tab or workspace. The marks sit in the tile's own frame, above its content and
 * below anything the host draws over the app (menus, confirm sheets). A face the person hid
 * draws nothing.
 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { useAgentChat } from "@/features/inbox/hooks/use-agent-chat";
import { useAgentSessions } from "@/features/viewer/hooks/use-agent-sessions";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { usePresenceControl } from "../lib/presence-control";
import { useFollowAgent, usePresenceFollow } from "../lib/presence-follow";
import { presenceItemOf, type PresenceItem, type PresenceRow } from "../lib/presence-item";
import type { AgentPresence } from "../lib/presence-model";
import { placeOf } from "../lib/presence-places";
import { usePresenceStore } from "../lib/presence-store";

/** How long after the agent's last step its pointer counts as driving; after that it is parked. */
const DRIVING_MS = 2_000;
/** How long a message the agent sends while parked keeps its pointer and bubble there. */
const BUBBLE_MS = 8_000;
/** The bubble's widest and how much of a message it shows. */
const BUBBLE_W = 240;
const BUBBLE_CHARS = 160;
/** The face on a cursor and on a tab pill. */
const CURSOR_FACE_PX = 16;
const PILL_FACE_PX = 14;
/** How often the marks are checked while agents have presence, beside the events that move them. */
const SETTLE_MS = 500;

type Presenced = { item: PresenceItem; presence: AgentPresence };

/** Each online agent's presence item, joined to its live session row: an agent with no row yet
 *  waits, and one whose session ended (its row gone, or no longer alive) draws nothing. */
function presencedOf(
  bySession: Readonly<Record<string, AgentPresence>>,
  rows: readonly (PresenceRow & { alive?: boolean })[],
): Presenced[] {
  const out: Presenced[] = [];
  const live = rows.filter((r) => r.alive !== false);
  for (const presence of Object.values(bySession)) {
    const row =
      live.find((r) => r.sessionId === presence.session) ??
      live.find((r) => r.handle === presence.agent);
    if (row) out.push({ item: presenceItemOf({ row, presence }), presence });
  }
  return out;
}

/** The time, ticking while `active`: tiles move, tabs switch and drivers stop between events. */
function useClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const every = window.setInterval(tick, SETTLE_MS);
    window.addEventListener("resize", tick);
    return () => {
      window.clearInterval(every);
      window.removeEventListener("resize", tick);
    };
  }, [active]);
  return now;
}

/** Where the pointer's tip goes on a target: just inside its left edge, at its middle. */
function pointAt(rect: { x: number; y: number; w: number; h: number }) {
  return { x: rect.x + Math.min(rect.w / 2, 12), y: rect.y + Math.min(rect.h / 2, 10) };
}

/** How long the pointer glides to its next target: a short hop quickly, a long one a little
 *  longer, so it never jumps. */
function glideMs(from: { x: number; y: number } | null, to: { x: number; y: number }): number {
  if (!from) return 0;
  return Math.round(
    Math.min(400, Math.max(250, 250 + Math.hypot(to.x - from.x, to.y - from.y) / 4)),
  );
}

/** The agent's colour: its mark's hint, else the focus colour. */
function colorOf(item: PresenceItem): string {
  const face = item.persona.face;
  return face.kind === "mark" && face.color ? face.color : "var(--ring)";
}

/** The pill a face rides on, in the stack made for it there on first use. */
function faceStackOf(pill: HTMLElement): HTMLElement {
  const found = pill.querySelector<HTMLElement>(":scope > [data-agent-faces]");
  if (found) return found;
  const stack = pill.ownerDocument.createElement("span");
  stack.dataset.agentFaces = "";
  stack.className = "cs-agent-faces";
  pill.appendChild(stack);
  return stack;
}

/** The agent's latest message to the person, from its chat thread: what its bubble says. */
function useLatestToPerson(item: PresenceItem) {
  const { messages, handle } = useAgentChat(item.session, getActiveTeamKey());
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.to === "human" && m.from === (handle || item.agent.handle)) return m;
  }
  return null;
}

/** A message's words for a bubble: its own preview, else its text, short and on one plain line. */
function bubbleText(message: { summary: string | null; text: string }): string {
  const words = (message.summary?.trim() || message.text).replace(/\s+/g, " ").trim();
  return words.length > BUBBLE_CHARS ? `${words.slice(0, BUBBLE_CHARS - 1)}…` : words;
}

/** One agent: its pointer in the tile it drives, or its face on a background tab's pill. */
function AgentMark({
  item,
  presence,
  now,
  glides,
  followed,
}: Presenced & { now: number; glides: boolean; followed: boolean }) {
  const { hidden } = usePresenceControl(item);
  const place = hidden ? null : placeOf(item.tile);
  const latest = useLatestToPerson(item);
  // A message sent since its last step, and still fresh: the agent talks where it points.
  const talking =
    !!latest && latest.createdAtMs >= presence.at && now - latest.createdAtMs < BUBBLE_MS;
  // Where the pointer points: its last target, in a tile the person can see. It stays there once
  // the agent stops (parked), and is only quieter.
  const target = place?.kind === "tile" && presence.rect ? pointAt(presence.rect) : null;
  const parked = !!target && now - presence.at >= DRIVING_MS && !talking;
  // Where the pointer is, how long its latest move takes and when it started: only the latest
  // target counts, and a new one glides from where the pointer is (or jumps, by the setting).
  const [move, setMove] = useState<{ x: number; y: number; ms: number; at: number } | null>(null);
  if (!target && move) setMove(null);
  if (target && (!move || move.x !== target.x || move.y !== target.y))
    setMove({ ...target, ms: glides ? glideMs(move, target) : 0, at: now });
  if (!place) return null;
  const color = { "--cs-agent-c": colorOf(item) } as CSSProperties;
  if (place.kind === "pill") {
    return createPortal(
      <span data-agent-pill={item.session} className="cs-agent-pill-face" style={color}>
        <AgentFaceView face={item.persona.face} size={PILL_FACE_PX} />
      </span>,
      faceStackOf(place.pill),
    );
  }
  if (!target) return null;
  const tip = target;
  const moveMs = move && move.x === tip.x && move.y === tip.y ? move.ms : 0;
  // Settled once its glide has run: only then does the bubble show, and it goes when it moves.
  const settled = !!move && move.x === tip.x && move.y === tip.y && now >= move.at + move.ms;
  const bubble = settled && talking && !parked && latest ? bubbleText(latest) : null;
  // Inside the tile, however narrow: the bubble is no wider than the tile allows.
  const bubbleW = Math.max(80, Math.min(BUBBLE_W, place.frame.clientWidth - 8));
  const bubbleAt = bubble
    ? {
        left: Math.max(4, Math.min(tip.x + 14, place.frame.clientWidth - bubbleW - 4)),
        top: Math.max(4, Math.min(tip.y + 36, place.frame.clientHeight - 72)),
      }
    : null;
  return createPortal(
    <div className="cs-agent-layer" aria-hidden>
      <div
        className="cs-agent-cursor"
        data-agent-cursor={item.session}
        data-agent-followed={followed ? "" : undefined}
        data-agent-parked={parked ? "" : undefined}
        data-agent-move-ms={moveMs}
        style={{
          ...color,
          transform: `translate(${tip.x}px, ${tip.y}px)`,
          transitionDuration: `${moveMs}ms`,
        }}
      >
        <svg className="cs-agent-pointer" width="14" height="18" viewBox="0 0 14 18">
          <path d="M1 1 L1 15 L4.6 11.6 L7.2 17 L9.6 15.9 L7 10.6 L12.4 10.6 Z" />
        </svg>
        <span className="cs-agent-tag">
          <AgentFaceView face={item.persona.face} size={CURSOR_FACE_PX} />
          <span className="cs-agent-name">{item.persona.name}</span>
        </span>
      </div>
      {bubble && bubbleAt && (
        <div
          className="cs-agent-bubble"
          data-agent-bubble={item.session}
          style={{ ...color, left: bubbleAt.left, top: bubbleAt.top, maxWidth: bubbleW }}
        >
          {bubble}
        </div>
      )}
    </div>,
    place.frame,
  );
}

/** Whether the pointer glides: the person's "Agent cursor" setting (Glide by default), never under
 *  reduced motion. */
function useGlides(): boolean {
  const choice = useViewerStore((s) => s.settings.agentCursor) ?? "glide";
  const reduced =
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  return choice === "glide" && !reduced;
}

/** Every agent at work in the person's tiles. Mount once, in main. */
export function AgentCursors() {
  const bySession = usePresenceStore((s) => s.bySession);
  const { sessions } = useAgentSessions();
  const presenced = useMemo(() => presencedOf(bySession, sessions ?? []), [bySession, sessions]);
  const glides = useGlides();
  // The person's follow, if they asked for one: it shows the followed agent's tile as it moves.
  useFollowAgent();
  const following = usePresenceFollow((s) => s.session);
  // Re-read the page and the clock as tiles move and drivers stop, between presence events. A
  // step newer than the clock's last tick is still driving.
  const now = useClock(presenced.length > 0);
  return (
    <>
      {presenced.map((p) => (
        <AgentMark
          key={p.item.session}
          {...p}
          now={now}
          glides={glides}
          followed={following === p.item.session}
        />
      ))}
    </>
  );
}
