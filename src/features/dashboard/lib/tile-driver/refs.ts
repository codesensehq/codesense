// SPDX-License-Identifier: MIT
/**
 * Refs for an agent driving a tile: `e1`, `e2`, … Each element keeps its ref for as long as it
 * lives, so a re-read names the same row the same way; a removed element's ref is never reused
 * and resolves to nothing (the agent re-reads). Refs belong to one registry, so one tile's refs
 * never reach another tile's elements.
 */
export class RefRegistry {
  private readonly byElement = new WeakMap<Element, string>();
  private readonly byRef = new Map<string, WeakRef<Element>>();
  private next = 1;

  /** The ref of `element`, given one the first time it is seen. */
  refFor(element: Element): string {
    const known = this.byElement.get(element);
    if (known) return known;
    const ref = `e${this.next++}`;
    this.byElement.set(element, ref);
    this.byRef.set(ref, new WeakRef(element));
    return ref;
  }

  /** The live element `ref` names inside `root`, or null when it is gone, moved out or unknown. */
  resolve(ref: unknown, root: Element): Element | null {
    if (typeof ref !== "string") return null;
    const element = this.byRef.get(ref)?.deref();
    if (!element) {
      this.byRef.delete(ref);
      return null;
    }
    if (!element.isConnected || !root.contains(element)) return null;
    return element;
  }

  /** Forgets refs whose elements were collected. */
  prune(): void {
    for (const [ref, weak] of this.byRef) if (!weak.deref()) this.byRef.delete(ref);
  }
}
