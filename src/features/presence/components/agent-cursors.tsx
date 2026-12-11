// SPDX-License-Identifier: MIT
/**
 * Agents at work in the person's tiles (D53), drawn by the host from the presence store alone. An
 * online agent's cursor never goes away (D69): it goes only when the agent's session ends, or the
 * person hides its face.
 *
 * - While the agent drives a tile the person can see, its cursor (a small pointer with its face
 *   and name) goes to each target as a hand would (D70): along a gentle curve, eased, at a pace set
 *   by the distance, landing inside the target, never on its corner. When the agent scrolls, the
 *   cursor stays where it is and the page moves under it.
 * - Once the agent is done, it glides home and rests there, still shown (D72), like a robot vacuum
 *   on its dock: home is where `cursorHomeOf` says (the agent's own tab, where its face shows,
 *   while the person views its workspace). With no home in view it rests where it stopped.
 * - An agent working in a workspace the person isn't viewing, with no home in view, docks at the
 *   window's edge with its face; clicking it follows the agent there (D73, the same Follow its face menu offers).
 * - An agent working in a tile behind another tab also shows its face on that tab's pill.
 * - Once the cursor settles at a target, a bubble beside it shows the agent's latest message to the
 *   person, in the app's own surface colours and type (D71). It never shows while the cursor moves
 *   or rests.
 *
 * Nothing here moves the person: it takes no focus and no pointer input (the edge dock is the
 * person's own button), scrolls nothing and switches no tab or workspace. The cursors sit above
 * the tiles and below anything the host draws over the app (menus, confirm sheets).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { useAgentChat } from "@/features/inbox/hooks/use-agent-chat";
import { useAgentSessions } from "@/features/viewer/hooks/use-agent-sessions";
import { agentKeyOfHandle } from "@/features/viewer/lib/session-of-agent-key";
import { getActiveTeamKey, NO_TEAM_SENTINEL } from "@/shared/lib/team-key";
import { useTeamFaces } from "@/shared/hooks/use-avatar-packs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { usePresenceControl } from "../lib/presence-control";
import { followAgent, useFollowAgent, usePresenceFollow } from "../lib/presence-follow";
import { presenceItemOf, type PresenceItem, type PresenceRow } from "../lib/presence-item";
import type { AgentPresence } from "../lib/presence-model";
import { pillOf, placeOf } from "../lib/presence-places";
import { usePresenceStore } from "../lib/presence-store";
import type { FaceSource } from "@/shared/lib/avatar-packs";

/** How long after the agent's last step it still counts as driving; after that it goes home. */
const DRIVING_MS = 2_000;
/** How long a message the agent sends at a target keeps its cursor and bubble there. */
const BUBBLE_MS = 8_000;
/** The bubble's widest and how much of a message it shows. */
const BUBBLE_W = 240;
const BUBBLE_CHARS = 160;
/** The face on a cursor (C13), on a tab pill and on the edge dock. */
const CURSOR_FACE_PX = 22;
const DOCK_FACE_PX = 16;
const PILL_FACE_PX = 14;
/** How often the marks are checked while agents have presence, beside the events that move them. */
const SETTLE_MS = 500;
/** The edge docks' spacing, from the window's top. */
const DOCK_TOP = 96;
const DOCK_STEP = 36;

type Point = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Presenced = { item: PresenceItem; presence: AgentPresence };

/**
 * Where an agent's cursor rests when it isn't driving (D72). While the person views its workspace,
 * that is the agent's own tab in its tile group, where its face shows. Outside it, there is no home
 * yet (the agent's row in the nav's Agents list is proposed): change `offWorkspaceHome` to place
 * one. Null with no home in view.
 */
function cursorHomeOf(item: PresenceItem): Point | null {
  return ownTabHome(item) ?? offWorkspaceHome(item);
}

/** The agent's own tab, where its face shows, when the person can see it. */
function ownTabHome(item: PresenceItem): Point | null {
  const key = agentKeyOfHandle(item.agent.handle);
  const pill = key ? pillOf(key) : null;
  return pill ? restOn(pill.getBoundingClientRect()) : null;
}

/** The home outside the agent's workspace: none until Trevor picks one. */
function offWorkspaceHome(_item: PresenceItem): Point | null {
  return null;
}

/** Where the cursor's tip rests on a home: near its left, a little below its middle. */
function restOn(box: DOMRect): Point | null {
  if (box.width === 0 && box.height === 0) return null;
  return {
    x: Math.round(box.left + Math.min(box.width / 2, 14)),
    y: Math.round(box.top + box.height * 0.6),
  };
}

/** Each online agent's presence item, joined to its live session row: an agent with no row yet
 *  waits, and one whose session ended (its row gone, or no longer alive) draws nothing. */
function presencedOf(
  bySession: Readonly<Record<string, AgentPresence>>,
  rows: readonly (PresenceRow & { alive?: boolean })[],
  faces: FaceSource,
): Presenced[] {
  const out: Presenced[] = [];
  const live = rows.filter((r) => r.alive !== false);
  for (const presence of Object.values(bySession)) {
    const row =
      live.find((r) => r.sessionId === presence.session) ??
      live.find((r) => r.handle === presence.agent);
    if (row) out.push({ item: presenceItemOf({ row, presence, faces }), presence });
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

/** A small, stable number from `seed`: the same target gets the same spot. */
function hashOf(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Where on a target the cursor lands, as a hand does: somewhere inside its middle (the middle
 * third across, the middle fifth down), never its corner, and the same spot each time for the same
 * target (`seed`).
 */
export function aimAt(rect: Rect, seed: string): Point {
  const h = hashOf(seed);
  const fx = 0.35 + ((h % 1000) / 1000) * 0.3;
  const fy = 0.4 + ((Math.floor(h / 1000) % 1000) / 1000) * 0.2;
  return { x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) };
}

/** How long a move takes at a person's pace: longer for a longer reach, as Fitts' law has it. */
export function reachMs(from: Point, to: Point): number {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.round(Math.min(1100, 280 + 110 * Math.log2(1 + d / 24)));
}

/** The points along a gentle curve from `from` to `to`, bowed to one side as a wrist bends it. */
function curveOf(from: Point, to: Point, steps = 12): Point[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  // The bend: a fifth of the reach, to the side a right hand sweeps.
  const bow = d * 0.2;
  const cx = (from.x + to.x) / 2 - (dy / (d || 1)) * bow;
  const cy = (from.y + to.y) / 2 + (dx / (d || 1)) * bow;
  const points: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    points.push({
      x: u * u * from.x + 2 * u * t * cx + t * t * to.x,
      y: u * u * from.y + 2 * u * t * cy + t * t * to.y,
    });
  }
  return points;
}

const translate = (p: Point) => `translate(${p.x}px, ${p.y}px)`;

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

/** Where the cursor goes now, and why. */
type Destination =
  | { kind: "target"; at: Point; frame: DOMRect }
  | { kind: "home"; at: Point }
  | { kind: "rest"; at: Point }
  | { kind: "dock" }
  | null;

/** A cursor's latest move: from where, to where, how long it takes and when it started. */
type Move = { from: Point | null; to: Point | null; ms: number; at: number };

/**
 * The cursor's motion: it sits at `at` and, when `at` changes, travels there along a curve at a
 * person's pace (or jumps, with `glides` off). The first place it appears it simply is. Returns
 * the element's ref, the last move's length, and whether it is still on its way.
 */
function useMotion(at: Point | null, glides: boolean, now: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [move, setMove] = useState<Move>({ from: null, to: null, ms: 0, at: 0 });
  // Only the latest destination counts: a new one starts a move from the last.
  if (at && (!move.to || move.to.x !== at.x || move.to.y !== at.y)) {
    const ms = move.to && glides ? reachMs(move.to, at) : 0;
    setMove({ from: move.to, to: at, ms, at: now });
  }
  useLayoutEffect(() => {
    const el = ref.current;
    const { from, to, ms } = move;
    if (!el || !from || !to || ms === 0 || typeof el.animate !== "function") return;
    // From where it is drawn now, even mid-move, so an interrupted move never jumps.
    const start = currentPoint(el) ?? from;
    el.getAnimations?.().forEach((a) => a.cancel());
    const anim = el.animate(
      curveOf(start, to).map((p) => ({ transform: translate(p) })),
      // A hand's reach: a quick start, a long gentle landing.
      { duration: ms, easing: "cubic-bezier(0.3, 0.1, 0.2, 1)" },
    );
    // A move cut short by the next is cancelled, which rejects its `finished`: nothing waits on it.
    anim.finished?.catch(() => {});
  }, [move]);
  return { ref, ms: move.ms, moving: now < move.at + move.ms };
}

/** Where a moving element is drawn now, from its running animation; null when it isn't moving. */
function currentPoint(el: HTMLElement): Point | null {
  if (!el.getAnimations?.().length) return null;
  const matrix = getComputedStyle(el).transform;
  const m = /matrix\(([^)]+)\)/.exec(matrix);
  if (!m) return null;
  const v = m[1]!.split(",").map(Number);
  return { x: v[4]!, y: v[5]! };
}

/** One online agent: its cursor, the face on a background tab's pill, or its dock at the edge. */
function AgentMark({
  item,
  presence,
  now,
  glides,
  followed,
  dockIndex,
}: Presenced & { now: number; glides: boolean; followed: boolean; dockIndex: number }) {
  const { hidden } = usePresenceControl(item);
  const place = hidden ? null : placeOf(item.tile);
  const latest = useLatestToPerson(item);
  // A message sent since its last step, and still fresh: the agent talks where it points.
  const talking =
    !!latest && latest.createdAtMs >= presence.at && now - latest.createdAtMs < BUBBLE_MS;
  const driving = now - presence.at < DRIVING_MS || talking;
  // Where the cursor last was, for a scroll (it stays) and for resting where it stopped.
  const [last, setLast] = useState<Point | null>(null);
  // A scroll's rect is its container's, and it lingers until a step names the next target: the
  // cursor never goes to it.
  const rectKey = presence.rect ? JSON.stringify(presence.rect) : null;
  const [scrolledRect, setScrolledRect] = useState<string | null>(null);
  if (presence.what === "scroll" && rectKey !== scrolledRect) setScrolledRect(rectKey);
  const holds = presence.what === "scroll" || (rectKey !== null && rectKey === scrolledRect);
  const dest: Destination = hidden
    ? null
    : destinationOf(item, presence, place, driving, last, holds);
  const at = dest && dest.kind !== "dock" ? dest.at : null;
  if (at && (!last || last.x !== at.x || last.y !== at.y)) setLast(at);
  const { ref: cursorRef, ms: moveMs, moving } = useMotion(at, glides, now);
  if (hidden) return null;
  const color = { "--cs-agent-c": colorOf(item) } as CSSProperties;
  const pillFace =
    place?.kind === "pill"
      ? createPortal(
          <span data-agent-pill={item.session} className="cs-agent-pill-face" style={color}>
            <AgentFaceView face={item.persona.face} size={PILL_FACE_PX} />
          </span>,
          faceStackOf(place.pill),
        )
      : null;
  if (dest?.kind === "dock") {
    return (
      <>
        {pillFace}
        {createPortal(
          <button
            type="button"
            className="cs-agent-dock"
            data-agent-dock={item.session}
            title={`Follow ${item.persona.name}`}
            aria-label={`${item.persona.name} is working elsewhere. Follow ${item.persona.name}`}
            style={{ ...color, top: DOCK_TOP + dockIndex * DOCK_STEP }}
            onClick={() => followAgent(item.session)}
          >
            <AgentFaceView face={item.persona.face} size={DOCK_FACE_PX} />
            <span className="cs-agent-name">{item.persona.name}</span>
          </button>,
          document.body,
        )}
      </>
    );
  }
  if (!dest) return pillFace;
  const resting = dest.kind !== "target";
  // Settled at its target once its move has run: only then does the bubble show, and it goes when
  // it moves on or the cursor goes home.
  const bubble = dest.kind === "target" && talking && !moving && latest ? bubbleText(latest) : null;
  const frame = dest.kind === "target" ? dest.frame : null;
  // Inside the tile, however narrow: the bubble is no wider than the tile allows.
  const bubbleW = frame ? Math.max(80, Math.min(BUBBLE_W, frame.width - 8)) : BUBBLE_W;
  const bubbleAt =
    bubble && frame
      ? {
          left: Math.max(
            frame.left + 4,
            Math.min(dest.at.x + 14, frame.left + frame.width - bubbleW - 4),
          ),
          top: Math.max(frame.top + 4, Math.min(dest.at.y + 36, frame.top + frame.height - 72)),
        }
      : null;
  return (
    <>
      {pillFace}
      {createPortal(
        <div className="cs-agent-float" aria-hidden>
          <div
            ref={cursorRef}
            className="cs-agent-cursor"
            data-agent-cursor={item.session}
            data-agent-followed={followed ? "" : undefined}
            data-agent-parked={resting ? "" : undefined}
            data-agent-home={dest.kind === "home" ? "" : undefined}
            data-agent-move-ms={moveMs}
            style={{ ...color, transform: translate(dest.at) }}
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
        document.body,
      )}
    </>
  );
}

/**
 * Where the agent's cursor goes. Driving a tile the person sees: its target, inside the tile's box.
 * While it `holds` (a scroll, or the scroll's lingering rect) it keeps its exact place, so the page
 * moves under it; so it does for a target out of the tile's view, or with no rect, never going to
 * a raw rect. Otherwise home, when one is in view. With no home: its last target while that tile
 * is still shown; the edge dock while its work is in a workspace the person isn't viewing; else
 * where it stopped.
 */
function destinationOf(
  item: PresenceItem,
  presence: AgentPresence,
  place: ReturnType<typeof placeOf>,
  driving: boolean,
  last: Point | null,
  holds = false,
): Destination {
  const frame = place?.kind === "tile" ? place.frame.getBoundingClientRect() : null;
  const target =
    frame && presence.rect ? targetIn(frame, presence.rect, targetSeed(presence)) : null;
  if (driving && frame) {
    const at = holds || !target ? last : target;
    if (at) return { kind: "target", at: clampIn(frame, at), frame };
  }
  const home = cursorHomeOf(item);
  if (home) return { kind: "home", at: home };
  if (target) return { kind: "rest", at: target };
  // Its work in a workspace the person isn't viewing: the edge dock, to follow it there.
  if (presence.tile && !place) return { kind: "dock" };
  return last ? { kind: "rest", at: last } : null;
}

/** Where the cursor lands on `rect` (relative to `frame`), on screen; null when the target is out
 *  of the tile's view (scrolled off, or a container larger than it), so the cursor keeps its place. */
function targetIn(frame: DOMRect, rect: Rect, seed: string): Point | null {
  const aim = aimAt(rect, seed);
  const sized = frame.width > 0 || frame.height > 0;
  if (sized && (aim.x < 0 || aim.y < 0 || aim.x > frame.width || aim.y > frame.height)) return null;
  return { x: Math.round(frame.left + aim.x), y: Math.round(frame.top + aim.y) };
}

/** `at`, kept inside the tile's box, a few pixels in from its edges. */
function clampIn(frame: DOMRect, at: Point): Point {
  if (frame.width === 0 && frame.height === 0) return at;
  const inside = (v: number, lo: number, size: number) =>
    Math.max(lo + 4, Math.min(v, lo + Math.max(4, size - 4)));
  return { x: inside(at.x, frame.left, frame.width), y: inside(at.y, frame.top, frame.height) };
}

/** The target's identity, for where on it the cursor lands: its ref, else its role and name. */
function targetSeed(presence: AgentPresence): string {
  const t = presence.target ?? {};
  const ref = typeof t.ref === "string" ? t.ref : "";
  return ref || `${String(t.role ?? "")}:${String(t.name ?? "")}:${presence.tile ?? ""}`;
}

/** Whether the cursor glides: the person's "Agent cursor" setting (Glide by default), never under
 *  reduced motion. */
function useGlides(): boolean {
  const choice = useViewerStore((s) => s.settings.agentCursor) ?? "glide";
  const reduced =
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  return choice === "glide" && !reduced;
}

/** Every online agent's cursor. Mount once, in main. */
export function AgentCursors() {
  const bySession = usePresenceStore((s) => s.bySession);
  const { sessions } = useAgentSessions();
  // The team's own faces, so an agent's custom avatar image is its face here too (C13).
  const faces = useTeamFaces(getActiveTeamKey() ?? NO_TEAM_SENTINEL);
  const presenced = useMemo(
    () => presencedOf(bySession, sessions ?? [], faces),
    [bySession, sessions, faces],
  );
  const glides = useGlides();
  // The person's follow, if they asked for one: it shows the followed agent's tile as it moves.
  useFollowAgent();
  const following = usePresenceFollow((s) => s.session);
  // Re-read the page and the clock as tiles move and drivers stop, between presence events. A
  // step newer than the clock's last tick is still driving.
  const now = useClock(presenced.length > 0);
  return (
    <>
      {presenced.map((p, i) => (
        <AgentMark
          key={p.item.session}
          {...p}
          now={now}
          glides={glides}
          followed={following === p.item.session}
          dockIndex={i}
        />
      ))}
    </>
  );
}
