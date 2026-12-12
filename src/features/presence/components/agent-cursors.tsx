// SPDX-License-Identifier: MIT
/**
 * Agents at work in the person's tiles (D53), drawn by the host from the presence store alone. An
 * online agent's cursor never goes away (D69): it goes only when the agent's session ends, the
 * person takes back its use of their apps (it fades out in place), or the person hides its face.
 * Only an agent the person lets use their apps draws a cursor (`presenceDraws`).
 *
 * - While the agent drives a tile the person can see, its cursor (a small pointer with its face
 *   and name) goes to each target as a hand would (D70): along a gentle curve, eased, at a pace set
 *   by the distance, landing inside the target, never on its corner. When the agent scrolls, the
 *   cursor stays where it is and the page moves under it.
 * - Between steps it parks where it stopped in the tile, quieter, for as long as its presence there
 *   lasts: no timer, and it never travels home. Its next step glides from there.
 * - Hidden, never destroyed: when its tile hides (a tab switched, a group expanded over it) or its
 *   presence there ends, it fades out in place; coming back (the tile shown again, or the agent
 *   acting there again) it fades in at the spot it had in that tile, then glides on.
 * - An agent working in a workspace the person isn't viewing, with no home in view, docks at the
 *   window's edge with its face; clicking it follows the agent there (D73, the same Follow its face menu offers).
 * - An agent working in a tile behind another tab also shows its face on that tab's pill.
 * - A cursor belongs to its target's tile: while that tile is out of sight (another tab shown,
 *   another group expanded over it), the agent shows only as its face, on its own tab's pill or
 *   docked at the edge, never as a cursor over another tile; it comes back at its live target once
 *   the tile shows again. While the agent drives, the cursor follows the tile's layout (a split
 *   resized, a group expanded or moved, the window resized) every frame, on its element.
 * - A click reads as a person's: the cursor arrives, settles, then presses (a slight squeeze and a
 *   ring from the tip); the page changes after the press shows (the frame waits for
 *   `reportArrival`).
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
import { toast } from "sonner";

import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { ErrorBoundary } from "@/shared/components/error-boundary";
import { useAgentChat } from "@/features/inbox/hooks/use-agent-chat";
import { useAgentSessions } from "@/features/viewer/hooks/use-agent-sessions";
import type { AgentFace } from "@/features/viewer/lib/agent-list-view";
import { getActiveTeamKey, NO_TEAM_SENTINEL } from "@/shared/lib/team-key";
import { useTeamFaces } from "@/shared/hooks/use-avatar-packs";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import type { MessageContentType } from "@/tauri/commands";
import { presenceDraws, usePresenceControl } from "../lib/presence-control";
import { followAgent, useFollowAgent, usePresenceFollow } from "../lib/presence-follow";
import { presenceItemOf, type PresenceItem, type PresenceRow } from "../lib/presence-item";
import type { AgentPresence } from "../lib/presence-model";
import { reportArrival } from "../lib/cursor-arrivals";
import { placeOf } from "../lib/presence-places";
import { usePresenceLanding } from "../lib/presence-go-to";
import { CursorChat, wordsOf } from "./cursor-chat";
import { ChatTether } from "./chat-tether";
import {
  CURSOR_CHAT_SWITCHES,
  closeCursorChat,
  minimizeCursorChat,
  moveCursorChat,
  openCursorChat,
  underFace,
  useOpenCursorChat,
} from "../lib/cursor-chat-open";
import {
  browserCursorOf,
  useBrowserArrivals,
  useBrowserPointerMirror,
} from "../lib/browser-pointer-mirror";
import { usePresenceStore } from "../lib/presence-store";
import type { FaceSource } from "@/shared/lib/avatar-packs";

/** How long after the agent's last step it still counts as driving; after that it goes home. */
const DRIVING_MS = 2_000;
/** Coming back to a tile, the cursor fades in where it was for this long, then goes on. */
const FADE_IN_MS = 500;
/** Its presence in a tile ending, it fades out in place for this long (`agent-cursors.css`). */
const FADE_OUT_MS = 600;
/** Each agent's last spot in each tile, relative to the tile's frame: where it comes back to.
 *  Kept for the app's run, so a cursor hidden (a tab switched, a tile behind another) reappears
 *  exactly there. */
const spots = new Map<string, Point>();
const spotKey = (session: string, tile: string) => `${session}\u0000${tile}`;
/** Each agent's last drawn cursor, to fade out in place when its session ends. */
const lastDrawn = new Map<string, { at: Point; name: string; color: string; face: AgentFace }>();
/** Forgets every remembered spot (tests). */
export function resetCursorSpotsForTests(): void {
  spots.clear();
  lastDrawn.clear();
}
/** A move that only follows its target (the tile's layout changed, the page scrolled). */
const FOLLOW_MS = 90;
/** How long a click's press shows at the cursor. */
const PRESS_MS = 320;
/** How long a message the agent sends at a target keeps its cursor and bubble there. */
const BUBBLE_MS = 8_000;
/** How much of a message the bubble's words show. */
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

/** Whether `el` is on screen for the person: not in a tile body the host keeps hidden (behind
 *  another tab, or behind an expanded group, whose tiles stay mounted). */
function isShown(el: Element): boolean {
  return el.isConnected && !el.closest('[data-tile-shown="false"]');
}

/** Each online agent's presence item, joined to its live session row: an agent with no row yet
 *  waits, and one whose session ended (its row gone, or no longer alive) draws nothing. A row is
 *  matched by its session; by the agent's handle only when it names no session, so an ended
 *  session's presence never takes over the same agent's next session (a second cursor). */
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
      live.find((r) => !r.sessionId && r.handle === presence.agent);
    if (row) out.push({ item: presenceItemOf({ row, presence, faces }), presence });
  }
  return out;
}

/** The time, ticking while `working` (an agent acted within `DRIVING_MS`: its tile may move under
 *  it, and its driving ends between events), and read again on a resize while any cursor shows.
 *  With every agent at rest nothing ticks: the marks wake themselves at their own next change
 *  (`useWakeAt`). */
function useClock(shown: boolean, working: (now: number) => boolean): number {
  const [now, setNow] = useState(() => Date.now());
  const ticking = shown && working(now);
  useEffect(() => {
    if (!shown) return;
    const tick = () => setNow(Date.now());
    window.addEventListener("resize", tick);
    return () => window.removeEventListener("resize", tick);
  }, [shown]);
  useEffect(() => {
    if (!ticking) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      if (stopped) return;
      setNow(Date.now());
      timer = setTimeout(tick, SETTLE_MS);
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [ticking]);
  return now;
}

/** `now`, or later once a timer woke the mark at the next of `deadlines` still ahead: the moments
 *  its look changes by time alone (it stops driving, its bubble goes, its press ends),
 *  so a mark at rest needs no clock between them. */
function useWakeAt(deadlines: readonly number[], now: number): number {
  const [woke, setWoke] = useState(0);
  const at = Math.max(now, woke);
  const next = deadlines.reduce((soonest, d) => (d > at && d < soonest ? d : soonest), Infinity);
  useEffect(() => {
    if (next === Infinity) return;
    const timer = setTimeout(() => setWoke(Date.now()), Math.max(0, next - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [next]);
  return at;
}

/**
 * Where on a target the pointer's tip lands: its exact centre, the same spot each time, so a click
 * reads as landing on what it acts on (a checkbox as much as a wide field). Not rounded: the tip
 * sits on the centre to the sub-pixel.
 */
export function aimAt(rect: Rect): Point {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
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
function bubbleText(
  message: { summary: string | null; text: string; contentType?: MessageContentType | null },
  name: string,
): string {
  const words = wordsOf(message, name).replace(/\s+/g, " ").trim();
  return words.length > BUBBLE_CHARS ? `${words.slice(0, BUBBLE_CHARS - 1)}…` : words;
}

/** Where the cursor goes now, and why. */
type Destination =
  | { kind: "target"; at: Point; frame: DOMRect }
  | { kind: "rest"; at: Point }
  | { kind: "dock" }
  | null;

/**
 * A cursor's latest move: from where, to where, how long it takes and when it started. `key` names
 * what it goes to (a step's target, home, a rest): a new `to` with the same key only follows it
 * (its tile's layout changed, its page scrolled), quickly and straight. `arrives` is the step time
 * a move to a target reports once it lands.
 */
type Move = {
  from: Point | null;
  to: Point | null;
  ms: number;
  at: number;
  key: string | null;
  follow: boolean;
  arrives: number | null;
};

/**
 * The cursor's motion: it sits at `at` and, when `at` changes, travels there along a curve at a
 * person's pace (or jumps, with `glides` off). The first place it appears it simply is. Returns
 * the element's ref, the last move's length, and whether it is still on its way.
 */
function useMotion(
  at: Point | null,
  glides: boolean,
  now: number,
  key: string | null,
  arrives: number | null,
  session: string,
) {
  const ref = useRef<HTMLDivElement>(null);
  const [move, setMove] = useState<Move>({
    from: null,
    to: null,
    ms: 0,
    at: 0,
    key: null,
    follow: false,
    arrives: null,
  });
  // Only the latest destination counts: a new one starts a move from the last.
  if (at && (!move.to || move.to.x !== at.x || move.to.y !== at.y || move.arrives !== arrives)) {
    const follow = !!move.to && key !== null && key === move.key;
    const still = !!move.to && move.to.x === at.x && move.to.y === at.y;
    const ms = !move.to || !glides || still ? 0 : follow ? FOLLOW_MS : reachMs(move.to, at);
    setMove({ from: move.to, to: at, ms, at: now, key, follow, arrives });
  }
  useLayoutEffect(() => {
    const el = ref.current;
    const { from, to, ms, follow, arrives: stepAt } = move;
    const landed = () => {
      if (stepAt !== null) reportArrival(session, stepAt);
    };
    if (!el || !from || !to || ms === 0 || typeof el.animate !== "function") {
      el?.getAnimations?.().forEach((a) => a.cancel());
      landed();
      return;
    }
    // From where it is drawn now, even mid-move, so an interrupted move never jumps.
    const start = currentPoint(el) ?? from;
    el.getAnimations?.().forEach((a) => a.cancel());
    const anim = el.animate(
      // Following its target: straight and quick. Going to a new one: a hand's curve.
      (follow ? [start, to] : curveOf(start, to)).map((p) => ({ transform: translate(p) })),
      // A hand's reach: a quick start, a long gentle landing (it decelerates onto the target).
      { duration: ms, easing: follow ? "linear" : "cubic-bezier(0.3, 0.1, 0.2, 1)" },
    );
    // A move cut short by the next is cancelled, which rejects its `finished`: nothing waits on
    // it; the next move reports the landing.
    anim.finished?.then(landed, () => {});
  }, [move, session]);
  return { ref, ms: move.ms, moving: now < move.at + move.ms && !move.follow };
}

/**
 * Re-renders on every frame the agent's tile changes on screen while `active`: its box (a split
 * resized, a group moved or expanded, the window resized) or whether it shows (a tab switched).
 * What the cursor draws is read from the live layout at render, so this keeps it on its element.
 */
function useLayoutFrames(tile: string | null, active: boolean): void {
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (!active || !tile) return;
    let seen: string | null = null;
    let frame = 0;
    const tick = () => {
      const place = placeOf(tile);
      let now = "none";
      if (place?.kind === "tile") {
        const r = place.frame.getBoundingClientRect();
        now = `tile:${isShown(place.frame)}:${r.left},${r.top},${r.width},${r.height}`;
      } else if (place) {
        now = `pill:${isShown(place.pill)}`;
      }
      if (seen !== null && now !== seen) setVersion((v) => v + 1);
      seen = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [tile, active]);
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
  glides,
  followed,
  dockIndex,
  now: clock,
}: Presenced & { now: number; glides: boolean; followed: boolean; dockIndex: number }) {
  const control = usePresenceControl(item);
  const { hidden } = control;
  // Its cursor (and its dock) only while the person lets it use their apps and shows its face:
  // taken back, it fades out in place; its face stays on a tab's pill unless hidden.
  const { overlay } = presenceDraws(control, false);
  const place = hidden ? null : placeOf(item.tile);
  const latest = useLatestToPerson(item);
  const now = useWakeAt(
    [
      presence.at + PRESS_MS + SETTLE_MS,
      presence.at + DRIVING_MS,
      latest ? latest.createdAtMs + BUBBLE_MS : 0,
    ],
    clock,
  );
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
  const moved: Destination = overlay ? destinationOf(presence, place, driving, last, holds) : null;
  // The tile it shows in now. Coming back to one (a tab switched back, a tile shown again, or the
  // agent acting there again) it fades in where it was in that tile, then goes on; leaving one, it
  // fades out in place. Hidden, never destroyed: its spot per tile is remembered.
  const box =
    place?.kind === "tile" && isShown(place.frame) ? place.frame.getBoundingClientRect() : null;
  const shownIn = box && moved && moved.kind !== "dock" ? item.tile : null;
  const [shown, setShown] = useState<{
    tile: string | null;
    appear: { at: Point | null; until: number } | null;
    leave: { at: Point; until: number } | null;
  }>({ tile: null, appear: null, leave: null });
  if (shownIn !== shown.tile) {
    const spot = shownIn ? spots.get(spotKey(item.session, shownIn)) : undefined;
    setShown({
      tile: shownIn,
      appear:
        shownIn && box
          ? {
              at: spot ? clampIn(box, { x: box.left + spot.x, y: box.top + spot.y }) : null,
              until: now + FADE_IN_MS,
            }
          : null,
      leave: shown.tile && last ? { at: last, until: now + FADE_OUT_MS } : null,
    });
  }
  const appearing = !!shown.appear && now < shown.appear.until;
  const leaving = shown.leave && now < shown.leave.until ? shown.leave.at : null;
  // Paused by the person: the cursor freezes exactly where it is until Resume (C11).
  const dest: Destination =
    appearing && shown.appear?.at
      ? { kind: "rest", at: shown.appear.at }
      : presence.paused && last && moved?.kind !== "dock" && moved !== null
        ? { kind: "rest", at: last }
        : moved;
  const at = dest && dest.kind !== "dock" ? dest.at : null;
  if (at && (!last || last.x !== at.x || last.y !== at.y)) setLast(at);
  // What the cursor goes to: a step's target (re-measured, it only follows), home or a rest.
  const moveKey =
    dest?.kind === "target"
      ? `target:${presence.at}:${typeof presence.target?.ref === "string" ? presence.target.ref : ""}`
      : (dest?.kind ?? null);
  const {
    ref: cursorRef,
    ms: moveMs,
    moving,
  } = useMotion(
    at,
    glides,
    now,
    moveKey,
    dest?.kind === "target" ? presence.at : null,
    item.session,
  );
  // While it may be seen at work, its tile's layout is followed frame by frame.
  useLayoutFrames(presence.tile, !hidden && !!shownIn);
  // The person opened the chat, from the bubble or a face: it stays where it opened, still,
  // while the cursor works.
  const opened = useOpenCursorChat(item.session);
  // A quick look landed on it: once its cursor is drawn and still, its chat opens docked there.
  // A landing the cursor never reached soon after is not acted on later.
  const landing = usePresenceLanding((s) => (s.session === item.session ? s.at : 0));
  const landed = useRef(0);
  useEffect(() => {
    if (!landing || landing === landed.current || !at || !shownIn || moving) return;
    if (Date.now() - landing > LANDING_MS) return;
    landed.current = landing;
    if (!opened) openCursorChat(item.session, at, "cursor");
    // `at`'s numbers stand for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landing, at?.x, at?.y, shownIn, moving, opened, item.session]);
  // Its spot in this tile, and its look, for when it comes back or its session ends.
  const spotAt = shownIn && box && at ? { x: at.x - box.left, y: at.y - box.top } : null;
  useEffect(() => {
    if (!shownIn || !spotAt) return;
    spots.set(spotKey(item.session, shownIn), spotAt);
    if (at)
      lastDrawn.set(item.session, {
        at,
        name: item.persona.name,
        color: colorOf(item),
        face: item.persona.face,
      });
    // The spot's numbers stand for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownIn, spotAt?.x, spotAt?.y, item.session]);
  // A click's press, once the cursor is there: keyed by its step, so each click shows its own.
  const pressing =
    dest?.kind === "target" &&
    presence.step === "acting" &&
    presence.what === "click" &&
    now - presence.at < PRESS_MS + SETTLE_MS;
  // Settled at its target: the agent's latest message, beside the cursor.
  const targetBubble =
    dest?.kind === "target" && talking && !moving && latest
      ? bubbleText(latest, item.persona.name)
      : null;
  // Over a Browser tab the page is a native view this cursor is drawn under: its overlay draws
  // the same cursor, sent from here (`browser-pointer-mirror.ts`).
  const mirrored = browserCursorOf({
    tile: item.tile,
    dest,
    frame:
      dest?.kind === "target"
        ? dest.frame
        : place?.kind === "tile"
          ? place.frame.getBoundingClientRect()
          : null,
    ms: moveMs,
    name: item.persona.name,
    color: colorOf(item),
    face: item.persona.face,
    bubble: targetBubble,
    pressing,
    faded: false,
  });
  useBrowserPointerMirror(item.session, mirrored);
  useBrowserArrivals(item.session, item.tile, presence.at);
  if (hidden) return null;
  const color = { "--cs-agent-c": colorOf(item) } as CSSProperties;
  const pillFace =
    place?.kind === "pill"
      ? createPortal(
          // The face on the tab it works behind opens its chat, docked under it (C9).
          <span
            role="button"
            tabIndex={-1}
            aria-label={`Chat with ${item.persona.name}`}
            data-agent-pill={item.session}
            className="cs-agent-pill-face"
            style={color}
            onClick={(e) => {
              e.stopPropagation();
              openCursorChat(
                item.session,
                underFace(e.currentTarget.getBoundingClientRect()),
                "pill",
              );
            }}
          >
            <AgentFaceView face={item.persona.face} size={PILL_FACE_PX} />
          </span>,
          faceStackOf(place.pill),
        )
      : null;
  const chatOpen =
    opened &&
    createPortal(
      <CursorChat
        item={item}
        tip={opened.tip}
        color={color}
        open
        opener={opened.from}
        at={opened.at ?? null}
        minimized={opened.minimized ?? false}
        onMove={(at) => moveCursorChat(item.session, at)}
        onMinimize={(on) => minimizeCursorChat(item.session, on)}
        avoid={
          dest?.kind === "target" && presence.rect ? targetBox(dest.frame, presence.rect) : null
        }
        onOpen={() => {}}
        onClose={() => closeCursorChat(item.session)}
      />,
      document.body,
    );
  const leavingCursor = leaving ? (
    <LeavingCursor
      session={item.session}
      at={leaving}
      name={item.persona.name}
      color={colorOf(item)}
      face={item.persona.face}
    />
  ) : null;
  if (dest?.kind === "dock") {
    return (
      <>
        {pillFace}
        {leavingCursor}
        {createPortal(
          <button
            type="button"
            className="cs-agent-dock"
            data-agent-dock={item.session}
            title={
              CURSOR_CHAT_SWITCHES.edgeFaceOpensChat
                ? `Chat with ${item.persona.name}`
                : `Follow ${item.persona.name}`
            }
            aria-label={
              CURSOR_CHAT_SWITCHES.edgeFaceOpensChat
                ? `${item.persona.name} is working elsewhere. Chat with ${item.persona.name}`
                : `${item.persona.name} is working elsewhere. Follow ${item.persona.name}`
            }
            style={{ ...color, top: DOCK_TOP + dockIndex * DOCK_STEP }}
            onClick={(e) =>
              CURSOR_CHAT_SWITCHES.edgeFaceOpensChat
                ? openCursorChat(
                    item.session,
                    underFace(e.currentTarget.getBoundingClientRect()),
                    "edge",
                  )
                : followAgent(item.session)
            }
          >
            <AgentFaceView face={item.persona.face} size={DOCK_FACE_PX} />
            <span className="cs-agent-name">{item.persona.name}</span>
          </button>,
          document.body,
        )}
        {chatOpen}
      </>
    );
  }
  if (!dest) {
    return (
      <>
        {pillFace}
        {leavingCursor}
        {chatOpen}
      </>
    );
  }
  const resting = dest.kind !== "target";
  // Settled at its target once its move has run: only then does the bubble show, and it goes when
  // it moves on or the cursor goes home.
  const bubble = targetBubble;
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
            data-agent-appearing={appearing ? "" : undefined}
            data-agent-paused={presence.paused ? "" : undefined}
            data-agent-mirrored={mirrored ? "" : undefined}
            data-agent-move-ms={moveMs}
            style={{ ...color, transform: translate(dest.at) }}
          >
            {pressing && (
              // A ring from the tip's exact pixel (the cursor's origin), under the pointer.
              <span key={`ring:${presence.at}`} className="cs-agent-press" data-agent-press="" />
            )}
            <svg
              key={pressing ? `press:${presence.at}` : "pointer"}
              className={pressing ? "cs-agent-pointer cs-agent-pressing" : "cs-agent-pointer"}
              width="14"
              height="18"
              viewBox="0 0 14 18"
            >
              <path d="M1 1 L1 15 L4.6 11.6 L7.2 17 L9.6 15.9 L7 10.6 L12.4 10.6 Z" />
            </svg>
            <span className="cs-agent-tag">
              <AgentFaceView face={item.persona.face} size={CURSOR_FACE_PX} />
              <span className="cs-agent-name">{item.persona.name}</span>
              {presence.paused && <span className="cs-agent-paused-tag">paused</span>}
            </span>
          </div>
        </div>,
        document.body,
      )}
      {/* One chat in one place, collapsed or open: opening it from its reply box keeps that box,
          its text and its focus, so nothing typed as it opens is lost. */}
      {chatOpen ||
        (bubble &&
          createPortal(
            // Collapsed, beside the settled cursor, it already reads as a chat: face, latest line
            // and a reply box.
            <CursorChat
              item={item}
              tip={dest.at}
              color={color}
              open={false}
              onOpen={() => openCursorChat(item.session, dest.at, "cursor")}
              onClose={() => closeCursorChat(item.session)}
            />,
            document.body,
          ))}
      {/* A thin dashed line in the agent's colour from the docked chat to its working cursor. */}
      {opened && <ChatTether session={item.session} color={color} />}
    </>
  );
}

/** A cursor fading out in place, its presence there over: the same pointer, face and name. */
function LeavingCursor({
  session,
  at,
  name,
  color,
  face,
}: {
  session: string;
  at: Point;
  name: string;
  color: string;
  face: AgentFace;
}) {
  return createPortal(
    <div className="cs-agent-float" aria-hidden>
      <div
        className="cs-agent-cursor"
        data-agent-leaving={session}
        style={{ "--cs-agent-c": color, transform: translate(at) } as CSSProperties}
      >
        <svg className="cs-agent-pointer" width="14" height="18" viewBox="0 0 14 18">
          <path d="M1 1 L1 15 L4.6 11.6 L7.2 17 L9.6 15.9 L7 10.6 L12.4 10.6 Z" />
        </svg>
        <span className="cs-agent-tag">
          <AgentFaceView face={face} size={CURSOR_FACE_PX} />
          <span className="cs-agent-name">{name}</span>
        </span>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Where the agent's cursor goes. Driving a tile the person sees: its target, inside the tile's box.
 * While it `holds` (a scroll, or the scroll's lingering rect) it keeps its exact place, so the page
 * moves under it; so it does for a target out of the tile's view, or with no rect, never going to
 * a raw rect. Otherwise it parks where it stopped (or at its last target) while that tile is
 * shown, never travelling home; the edge dock while its work is in a workspace the person isn't
 * viewing.
 */
function destinationOf(
  presence: AgentPresence,
  place: ReturnType<typeof placeOf>,
  driving: boolean,
  last: Point | null,
  holds = false,
): Destination {
  // Its tile, while the person can see it: the cursor is drawn only there.
  const frame =
    place?.kind === "tile" && isShown(place.frame) ? place.frame.getBoundingClientRect() : null;
  const target = frame && presence.rect ? targetIn(frame, presence.rect) : null;
  if (driving && frame) {
    const at = holds || !target ? last : target;
    if (at) return { kind: "target", at: clampIn(frame, at), frame };
  }
  // Done for now: it parks where it stopped, in the tile, for as long as its presence there lasts.
  if (frame && last) return { kind: "rest", at: clampIn(frame, last) };
  if (target) return { kind: "rest", at: target };
  // In a shown tile with nothing to aim at yet (it just opened the file): just inside the tile's
  // top-left corner, where it came in, never docked at the edge.
  if (frame)
    return { kind: "rest", at: clampIn(frame, { x: frame.left + ENTRY, y: frame.top + ENTRY }) };
  // Its tile out of sight: its face on its own tab's pill when that shows, else docked at the
  // edge, to follow it there; never a cursor left over another tile.
  if (presence.tile) return place?.kind === "pill" && isShown(place.pill) ? null : { kind: "dock" };
  return null;
}

/** How far inside a tile's top-left corner the cursor of an agent that just opened it rests. */
const ENTRY = 24;

/** Where the cursor lands on `rect` (relative to `frame`), on screen; null when the target is out
 *  of the tile's view (scrolled off, or a container larger than it), so the cursor keeps its place. */
function targetIn(frame: DOMRect, rect: Rect): Point | null {
  const aim = aimAt(rect);
  const sized = frame.width > 0 || frame.height > 0;
  if (sized && (aim.x < 0 || aim.y < 0 || aim.x > frame.width || aim.y > frame.height)) return null;
  return { x: frame.left + aim.x, y: frame.top + aim.y };
}

/** The target's box on screen: `rect` (relative to its tile) placed in the tile's `frame`. */
function targetBox(frame: DOMRect, rect: Rect): DOMRect {
  return new DOMRect(frame.left + rect.x, frame.top + rect.y, rect.w, rect.h);
}

/** `at`, kept inside the tile's box, a few pixels in from its edges. */
function clampIn(frame: DOMRect, at: Point): Point {
  if (frame.width === 0 && frame.height === 0) return at;
  const inside = (v: number, lo: number, size: number) =>
    Math.max(lo + 4, Math.min(v, lo + Math.max(4, size - 4)));
  return { x: inside(at.x, frame.left, frame.width), y: inside(at.y, frame.top, frame.height) };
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

/** How long a quick look's landing waits for the agent's cursor to be drawn and still. */
const LANDING_MS = 5_000;

/** Every online agent's cursor. Mount once, in main. A render error in them stays in them: the
 *  cursors and their chats go, with one note, and the rest of the window keeps running. Under the
 *  root boundary alone, it unmounted the whole app shell. */
export function AgentCursors() {
  return (
    <ErrorBoundary scope="presence" fallback={null} onError={presenceFailed}>
      <AgentCursorsLayer />
    </ErrorBoundary>
  );
}

const presenceFailed = () =>
  toast.error("Agent cursors hit an error and are off until the window reloads.");

function AgentCursorsLayer() {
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
  // A session that ended fades out where its cursor was.
  const [leaving, setLeaving] = useState<
    Array<{ session: string; until: number } & NonNullable<ReturnType<typeof lastDrawn.get>>>
  >([]);
  const before = useRef<string[]>([]);
  useEffect(() => {
    const live = presenced.map((p) => p.item.session);
    const ended = before.current.filter((s) => !live.includes(s));
    before.current = live;
    const fading = ended.flatMap((session) => {
      const drawn = lastDrawn.get(session);
      return drawn ? [{ session, ...drawn, until: Date.now() + FADE_OUT_MS }] : [];
    });
    if (fading.length)
      setLeaving((l) => [...l.filter((g) => !live.includes(g.session)), ...fading]);
  }, [presenced]);
  // Re-read the page and the clock as tiles move and drivers stop, between presence events, while
  // an agent is at work or a cursor fades out; at rest, a tile layout change places the cursors
  // again. A step newer than the clock's last tick is still driving.
  const now = useClock(
    presenced.length > 0 || leaving.length > 0,
    (at) =>
      presenced.some((p) => at - p.presence.at < DRIVING_MS + SETTLE_MS) ||
      leaving.some((g) => at < g.until),
  );
  useViewerStore((s) => s.foregroundLayout);
  useViewerStore((s) => s.foregroundLayoutByRail);
  useViewerStore((s) => s.workspaceTileLayout);
  useTileCellTabs((s) => s.byTeam);
  return (
    <>
      {leaving
        .filter((g) => now < g.until)
        .map((g) => (
          <LeavingCursor
            key={`leaving:${g.session}`}
            session={g.session}
            at={g.at}
            name={g.name}
            color={g.color}
            face={g.face}
          />
        ))}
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
