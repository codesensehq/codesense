// SPDX-License-Identifier: MIT
/**
 * The person's own hand in a tile: when they last scrolled, typed or clicked, and where. An agent's
 * explicit scroll waits while the person is at work in that tile, so the two never fight over its
 * view. Only the person's input counts (trusted events); every event the driver dispatches is
 * untrusted.
 */

/** How long after the person's last input in a tile an agent's scroll there waits. */
const PERSON_ACTIVE_MS = 2_000;

/** The input a person scrolls, types or clicks with. */
const PERSON_INPUT = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

type LastInput = { at: number; target: Node | null };

const lastInput = new WeakMap<Document, LastInput>();

/** Starts hearing the person's input in `doc`, once per document. `isPerson` tells their input
 *  from a page's or the driver's own events. */
export function watchPersonInput(
  doc: Document,
  isPerson: (event: Event) => boolean = (event) => event.isTrusted,
): void {
  if (lastInput.has(doc)) return;
  lastInput.set(doc, { at: Number.NEGATIVE_INFINITY, target: null });
  const mark = (event: Event) => {
    if (!isPerson(event)) return;
    // A node of this document; `instanceof Node` would miss a frame's own realm.
    const target =
      event.target && typeof (event.target as Node).nodeType === "number"
        ? (event.target as Node)
        : null;
    lastInput.set(doc, { at: Date.now(), target });
  };
  for (const type of PERSON_INPUT)
    doc.addEventListener(type, mark, { capture: true, passive: true });
}

/** Whether the person scrolled, typed or clicked under `root` in the last {@link PERSON_ACTIVE_MS}. */
export function personActiveIn(root: Element, now: number = Date.now()): boolean {
  const last = lastInput.get(root.ownerDocument);
  if (!last?.target || now - last.at >= PERSON_ACTIVE_MS) return false;
  return root === last.target || root.contains(last.target);
}
