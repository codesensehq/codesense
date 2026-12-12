// SPDX-License-Identifier: MIT
/**
 * The tile driver on host-rendered tiles (a docs or code viewer, a file viewer, a story page,
 * Notes, a page like Settings): the same snapshot and dispatcher as in a frame, run against the
 * tile's own body in this window. The engine names a tile by its key; the body is the one the
 * person sees (`[data-tile-body="<key>"]`, never a hidden team's, through `queryShown`), and the
 * root is its content (`[data-tile-content]`), so refs belong to one tile and an action never
 * reaches outside it.
 *
 * A tile whose body holds a frame (an app or HTML tile, the Inbox's built-in pane) is driven in
 * that frame: `describe` names the frame, and the engine then goes the frame's way.
 *
 * What a tile shows from upstream is untrusted: every content tile's text unless the host marks
 * its own chrome `data-cs-trusted`; a page (host UI) is trusted unless marked
 * `data-cs-untrusted`.
 */
import { awaitArrival } from "@/features/presence/lib/cursor-arrivals";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

import { act, type ActEnv, type ActOp } from "./act";
import { drawHighlight } from "./frame-entry";
import { FieldOwners } from "./field-owners";
import { watchPersonInput } from "./person-input";
import { RefRegistry } from "./refs";
import { snapshot } from "./snapshot";
import { placeHostRect, stepEmitter } from "./step-emitter";
import { describeTarget } from "./step-events";

/** Each tile's refs, by tile key: a ref of one tile never names another's element. */
const registries = new Map<string, RefRegistry>();
/** Each tile's fields the person took from the agents, by tile key. */
const owned = new Map<string, FieldOwners>();

function ownersOf(key: string): FieldOwners {
  let owners = owned.get(key);
  if (!owners) {
    owners = new FieldOwners();
    owned.set(key, owners);
  }
  return owners;
}

/** Pacing for host tiles; a spec shortens it. */
let hostTiming: ActEnv["timing"];
export function setHostDriverTiming(timing: ActEnv["timing"]) {
  hostTiming = timing;
}

function refsOf(key: string): RefRegistry {
  let refs = registries.get(key);
  if (!refs) {
    refs = new RefRegistry();
    registries.set(key, refs);
  }
  return refs;
}

/** The body of tile `key` the person sees in this window, if any. */
function tileBodyOf(key: string, doc: Document = document): HTMLElement | null {
  return queryShown<HTMLElement>(`[data-tile-body="${CSS.escape(key)}"]`, doc);
}

/** The element an agent reads and acts in: the body's content, below the tile's frame chrome. */
function hostTileRoot(body: Element): Element {
  return body.querySelector("[data-tile-content]") ?? body;
}

/** Whether a tile kind's text is the host's own UI rather than upstream content. */
function hostUi(key: string): boolean {
  return tileKindOf(key) === "page";
}

/** `event` on an act: the op's action event from the engine, which its steps are built on. */
export type HostDriveOp =
  | { kind: "describe" }
  | { kind: "snapshot" }
  | ({ kind: "act"; event?: unknown } & ActOp);

/** What the engine learns about a tile before it reads or acts. */
type HostTileFacts = {
  /** The tile is open and shown in this window. */
  shown: boolean;
  /** The frame its body holds, when it is an app or HTML tile: the engine drives that frame. */
  frameId?: string;
  /** The file it shows, for the engine's scope check. */
  file?: string;
};

function describe(body: HTMLElement | null): HostTileFacts {
  if (!body) return { shown: false };
  const root = hostTileRoot(body);
  const frame = root.querySelector<HTMLIFrameElement>("iframe[data-cs-frame-id]");
  const file = root.querySelector<HTMLElement>("[data-cs-file]")?.dataset.csFile;
  return {
    shown: body.dataset.tileShown === "true",
    ...(frame?.dataset.csFrameId ? { frameId: frame.dataset.csFrameId } : {}),
    ...(file ? { file } : {}),
  };
}

/** Runs one engine op on tile `key` in this window. */
export async function driveHostTile(
  key: string,
  op: HostDriveOp,
  doc: Document = document,
  /** Aborts when the person pauses the acting agent: the action stops at its next yield point. */
  signal?: AbortSignal,
): Promise<unknown> {
  watchPersonInput(doc);
  const body = tileBodyOf(key, doc);
  if (op.kind === "describe") return describe(body);
  if (!body || body.dataset.tileShown !== "true")
    throw new Error("that tile is not on screen in this window; open it, then read it again");
  const root = hostTileRoot(body);
  const refs = refsOf(key);
  const owners = ownersOf(key);
  const read = () => snapshot(root, refs, { untrustedByDefault: !hostUi(key), owners });
  if (op.kind === "snapshot") return read();
  if (op.kind === "act") {
    const { event, ...action } = op;
    const emit = stepEmitter(event);
    const ref = action.ref ?? "";
    // The agent whose cursor shows this action: it presses once the cursor is there.
    const session = (event as { by?: { session?: unknown } } | undefined)?.by?.session;
    const cursor = emit && typeof session === "string" && session !== "" ? session : null;
    const result = await act(root, refs, action, {
      timing: hostTiming,
      highlight: drawHighlight,
      paused: () => signal?.aborted === true,
      owners,
      ...(cursor ? { arrived: () => awaitArrival(cursor, Date.now()) } : {}),
      onStep:
        emit === null
          ? undefined
          : (step, element, progress) =>
              emit({
                step,
                ...(element
                  ? { target: describeTarget(element, ref), rect: placeHostRect(element, root) }
                  : {}),
                ...(progress ? { progress } : {}),
              }),
    });
    return result.status === "ok" || result.status === "yielded" || result.status === "paused"
      ? { ...result, elements: read().elements }
      : result;
  }
  throw new Error(`unknown drive op ${String((op as { kind?: unknown }).kind)}`);
}
