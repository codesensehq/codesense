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
 * rect in this frame's own viewport; the host places it in the tile. The host's
 * `{type:"codesense:drive-pause", id}` (the person paused the acting agent) stops that action at
 * its next character or step, and it answers `paused`.
 */
import { act, type ActOp, type Timing } from "./act";
import { FieldOwners } from "./field-owners";
import { watchPersonInput } from "./person-input";
import { RefRegistry } from "./refs";
import { OVERLAY_ATTR, snapshot } from "./snapshot";
import { describeTarget, viewportRect, type DriveStep } from "./step-events";

type DriveMessage = { type?: unknown; id?: unknown; op?: { kind?: unknown } & Partial<ActOp> };

type DriverWindow = Window &
  typeof globalThis & {
    __codesenseProxy?: { token?: string };
    /** Test seam: a spec shortens the pacing so it stays fast. */
    __codesenseDriverTiming?: Partial<Timing>;
    __codesenseDriver?: true;
  };

/** How long the outline takes to fade once the agent moves on. */
const OUTLINE_FADE_MS = 1_500;

/** Draws a host-owned outline over `element`, inside the frame; returns its removal, which fades
 *  it out over about 1.5 s (at once under reduced motion). */
export function drawHighlight(element: Element): () => void {
  const doc = element.ownerDocument;
  const rect = element.getBoundingClientRect();
  const box = doc.createElement("div");
  box.setAttribute(OVERLAY_ATTR, "");
  box.setAttribute("aria-hidden", "true");
  Object.assign(box.style, {
    position: "fixed",
    left: `${rect.left - 3}px`,
    top: `${rect.top - 3}px`,
    width: `${rect.width + 6}px`,
    height: `${rect.height + 6}px`,
    border: "2px solid var(--cs-highlight, Highlight)",
    borderRadius: "6px",
    boxShadow: "0 0 0 4px color-mix(in srgb, var(--cs-highlight, Highlight) 25%, transparent)",
    pointerEvents: "none",
    zIndex: "2147483647",
    boxSizing: "border-box",
  } satisfies Partial<CSSStyleDeclaration>);
  (doc.body ?? doc.documentElement).appendChild(box);
  return () => {
    const win = doc.defaultView;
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
  const run = async (
    op: NonNullable<DriveMessage["op"]>,
    onStep: (step: DriveStep) => void,
    id: number,
  ) => {
    if (op.kind === "snapshot") return read();
    if (op.kind === "act") {
      const ref = typeof op.ref === "string" ? op.ref : "";
      const result = await act(root(), refs, op as ActOp, {
        timing: w.__codesenseDriverTiming,
        highlight: drawHighlight,
        paused: () => paused.has(id),
        owners,
        onStep: (step, element, progress) =>
          onStep({
            step,
            ...(element
              ? { target: describeTarget(element, ref), rect: viewportRect(element) }
              : {}),
            ...(progress ? { progress } : {}),
          }),
      });
      return result.status === "ok" || result.status === "yielded" || result.status === "paused"
        ? { ...result, elements: read().elements }
        : result;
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
    run(d.op, onStep, id)
      .finally(() => paused.delete(id))
      .then(
        (result) => reply({ ok: true, result }),
        (error: unknown) =>
          reply({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
  });
}
