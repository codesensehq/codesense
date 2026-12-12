// SPDX-License-Identifier: MIT
/**
 * The tile driver as the host injects it into an app or HTML tile's frame (bundled to
 * `dashboard_kit/tile-driver.min.js` by `scripts/build-tile-driver.mjs`, served at
 * `/kit/v1/tile-driver.js`). It answers only its parent window, the host:
 *
 * - `{type:"codesense:drive", id, op:{kind:"snapshot"}}` → the tile's elements;
 * - `{type:"codesense:drive", id, op:{kind:"act", …}}` → the action's outcome, with the elements
 *   after it.
 *
 * The answer is `{type:"codesense:drive-result", id, ok, result | error, token}`, with the page's
 * frame token as every bridge message carries it. While an action runs, each of its steps goes to
 * the host as `{type:"codesense:drive-step", id, step, target?, rect?, progress?, token}`, the
 * rect in this frame's own viewport; the host places it in the tile. A step whose element moved
 * while the action runs (a scroll into view, a reflow) is sent again with `follow: true`. When the
 * host's drive message says `cursor: true`, the host draws the agent's cursor and answers
 * `{type:"codesense:drive-arrived", id}` once it reached the target: the action presses only then
 * (at most a cap later). The host's
 * `{type:"codesense:drive-pause", id}` (the person paused the acting agent) stops that action at
 * its next character or step, and it answers `paused`.
 */
import { act, type ActOp, type Timing } from "./act";
import { FieldOwners } from "./field-owners";
import { watchPersonInput } from "./person-input";
import { RefRegistry } from "./refs";
import { OVERLAY_ATTR, snapshot } from "./snapshot";
import { describeTarget, viewportRect, type DriveStep } from "./step-events";

type DriveMessage = {
  type?: unknown;
  id?: unknown;
  op?: { kind?: unknown } & Partial<ActOp>;
  /** The host draws a cursor for this action and says when it arrived. */
  cursor?: unknown;
};

type DriverWindow = Window &
  typeof globalThis & {
    __codesenseProxy?: { token?: string };
    /** Test seam: a spec shortens the pacing so it stays fast. */
    __codesenseDriverTiming?: Partial<Timing>;
    __codesenseDriver?: true;
  };

/** How long the outline takes to fade once the agent moves on. */
const OUTLINE_FADE_MS = 1_500;

/** Places the outline `box` around `element`'s live box, 3 px out on each side. */
function placeOutline(box: HTMLElement, element: Element) {
  const rect = element.getBoundingClientRect();
  box.style.left = `${rect.left - 3}px`;
  box.style.top = `${rect.top - 3}px`;
  box.style.width = `${rect.width + 6}px`;
  box.style.height = `${rect.height + 6}px`;
}

/** Draws a host-owned outline over `element`, inside the frame; returns its removal, which fades
 *  it out over about 1.5 s (at once under reduced motion). The outline is anchored to the element:
 *  it is measured again on every frame while it shows, so a scroll (the agent's own smooth one
 *  that brings the target into view, or the person's), a resize or a reflow never leaves it
 *  behind. */
export function drawHighlight(element: Element): () => void {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const box = doc.createElement("div");
  box.setAttribute(OVERLAY_ATTR, "");
  box.setAttribute("aria-hidden", "true");
  Object.assign(box.style, {
    position: "fixed",
    border: "2px solid var(--cs-highlight, Highlight)",
    borderRadius: "6px",
    boxShadow: "0 0 0 4px color-mix(in srgb, var(--cs-highlight, Highlight) 25%, transparent)",
    pointerEvents: "none",
    zIndex: "2147483647",
    boxSizing: "border-box",
  } satisfies Partial<CSSStyleDeclaration>);
  placeOutline(box, element);
  (doc.body ?? doc.documentElement).appendChild(box);
  const follow = () => {
    if (!box.isConnected) return;
    placeOutline(box, element);
    win?.requestAnimationFrame(follow);
  };
  win?.requestAnimationFrame(follow);
  return () => {
    if (!win || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      box.remove();
      return;
    }
    box.style.transition = `opacity ${OUTLINE_FADE_MS}ms ease-out`;
    box.style.opacity = "0";
    win.setTimeout(() => box.remove(), OUTLINE_FADE_MS);
  };
}

/** Installs the driver in `win`. Idempotent. */
export function installDriver(win: Window & typeof globalThis) {
  const w = win as DriverWindow;
  if (w.__codesenseDriver) return;
  w.__codesenseDriver = true;
  // The person's input from the start, so an agent's first scroll already knows their hand.
  watchPersonInput(w.document);
  const refs = new RefRegistry();
  const owners = new FieldOwners();
  const root = () => w.document.body ?? w.document.documentElement;
  const read = () => snapshot(root(), refs, { untrustedByDefault: true, owners });
  /** The drive ids whose agent the person paused. */
  const paused = new Set<number>();
  /** Per drive id, the wait for the host's cursor to reach the latest target. */
  const arrivals = new Map<number, () => void>();
  const run = async (
    op: NonNullable<DriveMessage["op"]>,
    onStep: (step: DriveStep) => void,
    id: number,
    cursor: boolean,
  ) => {
    if (op.kind === "snapshot") return read();
    if (op.kind === "act") {
      const ref = typeof op.ref === "string" ? op.ref : "";
      // The step in progress, kept anchored to its element: while the action runs, its rect is
      // measured again each frame and sent again when it moved (a scroll into view, a reflow), so
      // the host's cursor stays on the element as the outline does.
      let current: { report: DriveStep; element: Element } | null = null;
      let running = true;
      const track = () => {
        if (!running) return;
        if (current && current.element.isConnected) {
          const rect = viewportRect(current.element);
          const sent = current.report.rect;
          if (
            !sent ||
            sent.x !== rect.x ||
            sent.y !== rect.y ||
            sent.w !== rect.w ||
            sent.h !== rect.h
          ) {
            current.report = { ...current.report, rect };
            onStep({ ...current.report, follow: true });
          }
        }
        w.requestAnimationFrame(track);
      };
      w.requestAnimationFrame(track);
      try {
        const result = await act(root(), refs, op as ActOp, {
          timing: w.__codesenseDriverTiming,
          highlight: drawHighlight,
          paused: () => paused.has(id),
          owners,
          ...(cursor
            ? {
                arrived: () =>
                  new Promise<void>((resolve) => {
                    arrivals.set(id, resolve);
                  }),
              }
            : {}),
          onStep: (step, element, progress) => {
            const report: DriveStep = {
              step,
              ...(element
                ? { target: describeTarget(element, ref), rect: viewportRect(element) }
                : {}),
              ...(progress ? { progress } : {}),
            };
            // A last step (yielded, done) is sent once; only a step in progress is followed.
            current =
              element && (step === "moving" || step === "acting") ? { report, element } : null;
            onStep(report);
          },
        });
        return result.status === "ok" || result.status === "yielded" || result.status === "paused"
          ? { ...result, elements: read().elements }
          : result;
      } finally {
        running = false;
        arrivals.delete(id);
      }
    }
    throw new Error(`unknown drive op ${String(op.kind)}`);
  };
  w.addEventListener("message", (event: MessageEvent<DriveMessage>) => {
    const d = event.data;
    if (event.source !== w.parent || !d) return;
    if (d.type === "codesense:drive-pause" && typeof d.id === "number") {
      paused.add(d.id);
      return;
    }
    if (d.type === "codesense:drive-arrived" && typeof d.id === "number") {
      arrivals.get(d.id)?.();
      arrivals.delete(d.id);
      return;
    }
    if (d.type !== "codesense:drive") return;
    if (typeof d.id !== "number" || !d.op || typeof d.op !== "object") return;
    const reply = (body: Record<string, unknown>) =>
      w.parent.postMessage(
        { token: w.__codesenseProxy?.token, type: "codesense:drive-result", id: d.id, ...body },
        "*",
      );
    const onStep = (step: DriveStep) =>
      w.parent.postMessage(
        { token: w.__codesenseProxy?.token, type: "codesense:drive-step", id: d.id, ...step },
        "*",
      );
    const id = d.id;
    run(d.op, onStep, id, d.cursor === true)
      .finally(() => paused.delete(id))
      .then(
        (result) => reply({ ok: true, result }),
        (error: unknown) =>
          reply({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
  });
}
