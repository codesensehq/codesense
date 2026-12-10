// SPDX-License-Identifier: MIT
/**
 * Fields the person has taken from agents, in one tile: once the person types into a field an
 * agent was filling or had filled, it is theirs. An agent's later action on it answers `yielded`
 * without touching it, and the tile's elements tag it `owner: "person"`, so presence can show
 * "You" on it. It stays the person's while the tile is open; the person hands it back by emptying
 * it. Only trusted input counts: everything the driver dispatches is untrusted.
 */
const PERSON_INPUT = ["keydown", "beforeinput", "input", "paste"] as const;

function isEmpty(field: Element): boolean {
  const win = field.ownerDocument.defaultView;
  if (win && (field instanceof win.HTMLInputElement || field instanceof win.HTMLTextAreaElement))
    return field.value === "";
  if (win && field instanceof win.HTMLSelectElement) return false;
  return (field.textContent ?? "") === "";
}

export class FieldOwners {
  private readonly owned = new WeakSet<Element>();
  private readonly watched = new WeakSet<Element>();

  /** Whether the person has taken `field`. */
  owns(field: Element): boolean {
    return this.owned.has(field);
  }

  /** The person took `field` (typed into it while an agent filled it). */
  take(field: Element): void {
    this.owned.add(field);
    this.watch(field);
  }

  /** Watches a field an agent filled: the person's typing in it later takes it, and their
   *  emptying it hands it back. */
  watch(field: Element): void {
    if (this.watched.has(field)) return;
    this.watched.add(field);
    const heard = (event: Event) => {
      if (!event.isTrusted) return;
      // `input` comes after the edit: an emptied field is handed back. Any other of the
      // person's edits takes it.
      if (event.type === "input" && isEmpty(field)) this.owned.delete(field);
      else this.owned.add(field);
    };
    for (const type of PERSON_INPUT) field.addEventListener(type, heard, true);
  }
}
