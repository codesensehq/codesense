// SPDX-License-Identifier: MIT
/**
 * An agent's cursor over a Browser tab. The page is a native view above the tile, so the web
 * cursor (`agent-cursors.tsx`) would be drawn under it: while its destination is a target in a
 * Browser tab, the same move goes to the tab's native overlay, which draws the same pointer, face,
 * name and bubble along the same curve. One source decides where the cursor goes; the overlay only
 * draws it.
 *
 * What the overlay gets, per tab: the point (relative to the tab, top-left CSS px), how long the
 * move takes, the agent's name, colour and face (as an image), and the bubble's text once the
 * cursor settles. `null` takes the cursor off the page: the web cursor goes on from there.
 */
import { useEffect, useMemo, useRef } from "react";

import type { AgentFace } from "@/features/viewer/lib/agent-list-view";
import { browserCursorArrived, browserPointer, type BrowserPointerView } from "@/tauri/commands";

import { awaitArrival } from "./cursor-arrivals";

/** The face's size on the cursor (C13), and the scale it is drawn at for the overlay. */
const FACE_PX = 22;
const FACE_SCALE = 2;

/** Whether `tile` is a Browser tab's key. */
export const isBrowserTile = (tile: string | null | undefined): tile is string =>
  !!tile && tile.startsWith("browser:");

/** A CSS colour as the overlay takes it: `var(--x)` resolved against the document. */
export function resolvedColor(color: string): string {
  const v = /^var\((--[\w-]+)\)$/.exec(color.trim());
  if (!v || typeof document === "undefined") return color;
  return getComputedStyle(document.documentElement).getPropertyValue(v[1]!).trim() || color;
}

/** The face drawn on a canvas, as a PNG data URL; null when it can't be drawn (no canvas). */
export async function faceImage(face: AgentFace, color: string): Promise<string | null> {
  if (typeof document === "undefined") return null;
  const size = FACE_PX * FACE_SCALE;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  if (face.kind === "image") {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = face.src;
    try {
      await img.decode();
      ctx.drawImage(img, 0, 0, size, size);
    } catch {
      return null;
    }
  } else {
    ctx.fillStyle = resolvedColor(face.color ?? color);
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "#fff";
    ctx.font = `600 ${Math.round(size * 0.42)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(face.text, size / 2, size / 2 + 1);
  }
  try {
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

export interface MirroredCursor {
  tile: string;
  /** The cursor's point, relative to the tab. */
  x: number;
  y: number;
  /** How long the move there takes; 0 jumps. */
  ms: number;
  name: string;
  color: string;
  face: AgentFace;
  bubble: string | null;
  /** A press is landing: the ring shows. */
  pressing: boolean;
  /** Idle: the cursor fades out. */
  faded: boolean;
  /** The step the cursor goes to (`presence.at`): the browser's act waits for it to arrive. */
  stepAt: number;
}

/** The cursor to mirror over a Browser tab: the web cursor's target, or where it rests, when that
 *  point is on the tab's page; null otherwise (home, the edge dock, or another tile). `dest.at`
 *  and `frame` are in window coordinates; the overlay takes the point relative to the tab. */
export function browserCursorOf(input: {
  tile: string | null;
  dest: { kind: string; at?: { x: number; y: number } } | null;
  frame: { left: number; top: number; width: number; height: number } | null;
  ms: number;
  name: string;
  color: string;
  face: AgentFace;
  bubble: string | null;
  pressing: boolean;
  faded: boolean;
  stepAt: number;
}): MirroredCursor | null {
  const { tile, dest, frame } = input;
  if (!isBrowserTile(tile) || !dest || !frame || !dest.at) return null;
  if (dest.kind !== "target" && dest.kind !== "rest") return null;
  const x = dest.at.x - frame.left;
  const y = dest.at.y - frame.top;
  if (x < 0 || y < 0 || x > frame.width || y > frame.height) return null;
  return {
    tile,
    x: Math.round(x),
    y: Math.round(y),
    ms: input.ms,
    name: input.name,
    color: input.color,
    face: input.face,
    bubble: input.bubble,
    pressing: input.pressing,
    faded: input.faded,
    stepAt: input.stepAt,
  };
}

/** Sends `cursor` to its Browser tab's overlay while it is set, and takes it off when it goes. */
export function useBrowserPointerMirror(session: string, cursor: MirroredCursor | null): void {
  const sent = useRef<string | null>(null);
  const faceKey = cursor ? JSON.stringify(cursor.face) : null;
  const face = useMemo(
    () => (cursor ? faceImage(cursor.face, cursor.color) : Promise.resolve(null)),
    // The face only changes with the face itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [faceKey],
  );
  const tile = cursor?.tile ?? null;
  const key = cursor
    ? JSON.stringify([
        cursor.x,
        cursor.y,
        cursor.ms,
        cursor.name,
        cursor.bubble,
        cursor.pressing,
        cursor.faded,
        faceKey,
      ])
    : null;
  // The browser's act waits for the cursor at its target (arrive, settle, press): the web cursor
  // reports its arrival as its move lands, and the same move draws over the page.
  const stepAt = cursor?.stepAt ?? null;
  useEffect(() => {
    if (!tile || stepAt === null) return;
    let live = true;
    void awaitArrival(session, stepAt).then(() => {
      if (live) void browserCursorArrived(tile).catch(() => {});
    });
    return () => {
      live = false;
    };
  }, [session, tile, stepAt]);
  useEffect(() => {
    if (!cursor) return;
    let live = true;
    void face.then((image) => {
      if (!live) return;
      const view: BrowserPointerView = {
        session,
        x: cursor.x,
        y: cursor.y,
        ms: cursor.ms,
        name: cursor.name,
        color: resolvedColor(cursor.color),
        face: image,
        bubble: cursor.bubble,
        pressing: cursor.pressing,
        faded: cursor.faded,
      };
      sent.current = cursor.tile;
      void browserPointer(cursor.tile, view).catch(() => {});
    });
    return () => {
      live = false;
    };
    // `key` stands for the cursor's fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, face, session]);
  // Off the page: the tab it was on loses it.
  useEffect(() => {
    if (tile) return;
    const was = sent.current;
    if (!was) return;
    sent.current = null;
    void browserPointer(was, null).catch(() => {});
  }, [tile]);
  useEffect(
    () => () => {
      const was = sent.current;
      if (was) void browserPointer(was, null).catch(() => {});
    },
    [],
  );
}
