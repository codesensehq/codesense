// SPDX-License-Identifier: MIT
/**
 * What an agent does to a tile, by ref: click, type, press, select, scroll, hover, and show (point
 * the person at something: no event, no edit). Each action
 * dispatches the event sequence a person's input makes (pointer and mouse events for a click;
 * keydown, keypress, beforeinput, input and keyup per character for typing; change at the end)
 * and sets values through the element's native setter, so React and plain listeners both see the
 * edit.
 *
 * - It never takes the person's focus: no action calls `.focus()` while their focus is outside
 *   this tile. A control that can only take text focused (a contenteditable) or a Tab that moves
 *   focus is done only when their focus is already in the tile; otherwise the answer is
 *   `refused` (`needs-focus`).
 *
 * - In a tile the person can see, the agent's target comes into view: the tile's own scroll
 *   container scrolls smoothly to centre it (at once under reduced motion), never the app around a
 *   host tile, and never while the person has scrolled, typed or clicked in the tile within the
 *   last 2 s (`PERSON_ACTIVE_MS`). Nothing moves the person to another tile. The outline fades
 *   about 1.5 s after the agent moves on.
 * - An explicit `scroll` is the view's own move: only the agent the person is talking to, or one
 *   they made present, may make it (`mayDrive`, which the engine decides); anyone else's is
 *   refused (`not-talking-to`). It waits (`yielded`, `person-active`) while the person's hand is in
 *   the tile.
 * - A ref that names nothing live under the root answers `stale`: the agent re-reads, nothing is
 *   guessed.
 * - A control marked `data-cs-confirm` is not touched unless the engine's confirm policy cleared
 *   this action (`confirmAllowed`); otherwise the answer is `confirm`, naming the control.
 * - Typing is paced so a person can watch it, unless `pace: "instant"`. If the person types into,
 *   presses on or focuses the field being filled, typing stops at once, keeps what is there, and
 *   answers `yielded` (`person-editing`). Their focus moving elsewhere (typing in a chat, say) is
 *   not a yield. The person's input is told apart by `isTrusted`: every event this module
 *   dispatches is untrusted.
 *
 * Works on any root element: a frame's body, or a host tile's own root.
 */
import { personActiveIn, watchPersonInput } from "./person-input";
import type { RefRegistry } from "./refs";
import { CONFIRM_ATTR, cap, isHidden, roleOf } from "./snapshot";
import { computeAccessibleName } from "dom-accessibility-api";

import type { FieldOwners } from "./field-owners";
import type { StepReport } from "./step-events";

const ACTIONS = ["click", "type", "press", "select", "scroll", "hover", "show"] as const;
type ActionName = (typeof ACTIONS)[number];

export type ActOp = {
  action: ActionName;
  ref?: string;
  text?: string;
  /** `type`: press Enter after the text. */
  submit?: boolean;
  /** `type`: add to what the field holds instead of replacing it. */
  append?: boolean;
  /** `press`: a key, optionally with modifiers, like `Enter`, `ArrowDown` or `Shift+Tab`. */
  key?: string;
  /** `select`: an option's label or value. */
  option?: string;
  /** `scroll` without a ref: which way to scroll the page (or the ref's scroll container). */
  direction?: "up" | "down";
  /** `type`: `instant` for bulk work; a watchable pace otherwise. */
  pace?: "human" | "instant";
  /** Set by the engine once its confirm policy allowed this action on a `data-cs-confirm` control. */
  confirmAllowed?: boolean;
  /** Set by the engine for the agent the person is talking to, or made present: it may move their
   *  view. */
  mayDrive?: boolean;
};

type ActTarget = {
  ref: string;
  role: string;
  name: string;
  confirm?: true;
  request?: string;
};

type ActResult =
  | { status: "ok"; target?: ActTarget; typed?: number }
  | { status: "stale"; message: string }
  | { status: "invalid"; message: string; target?: ActTarget }
  | { status: "confirm"; target: ActTarget }
  | { status: "refused"; reason: "needs-focus"; target?: ActTarget }
  | { status: "refused"; reason: "not-talking-to"; target?: ActTarget }
  | { status: "yielded"; reason: "person-editing"; target: ActTarget; typed: number }
  | { status: "yielded"; reason: "person-active"; target?: ActTarget }
  /** The person paused this agent: it stopped at its next character or step, keeping what it
   *  typed. */
  | { status: "paused"; target?: ActTarget; typed: number };

export type Timing = {
  /** How long the target is outlined before the action. */
  highlightMs: number;
  /** Per character, for text up to `charLimit` characters. */
  charMs: number;
  charLimit: number;
  /** The whole of a longer text, typed a word at a time. */
  longTextMs: number;
  /** After the action, before the answer, so the page can react. */
  settleMs: number;
  /** The longest the action waits for the host's cursor to reach the target: a visual never
   *  holds an action up for long, nor fails it. */
  arriveCapMs: number;
  /** Once the cursor is there, a hand's settle before it presses. */
  pressSettleMs: number;
  /** From the press showing (the `acting` step) to the click itself: the page changes after the
   *  person sees the press, never before. */
  pressLeadMs: number;
};

const HUMAN_TIMING: Timing = {
  highlightMs: 300,
  charMs: 55,
  charLimit: 80,
  longTextMs: 4_000,
  settleMs: 60,
  arriveCapMs: 1_400,
  pressSettleMs: 100,
  pressLeadMs: 60,
};

export type ActEnv = {
  timing?: Partial<Timing>;
  sleep?: (ms: number) => Promise<void>;
  /** Draws the outline on `element`; returns its removal. */
  highlight?: (element: Element) => () => void;
  /** Hears each step: outlining the target, acting on it, typing progress, a yield, done. */
  onStep?: StepReport;
  /** Resolves once the host's cursor reached the target named by the latest `moving` step; none
   *  when no cursor follows (the action waits only its outline time). */
  arrived?: () => Promise<void>;
  /** Whether the person is at work under `root` now; the person-input watcher by default. */
  personActive?: (root: Element) => boolean;
  /** True once the person has paused the acting agent: the action stops at its next character
   *  or step. */
  paused?: () => boolean;
  /** The fields the person has taken in this tile: an agent's action on one yields untouched,
   *  and a field an agent fills is watched for the person taking it later. */
  owners?: FieldOwners;
};

const STALE = { status: "stale", message: "stale: re-read" } as const;

const realSleep = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

function targetOf(element: Element, ref: string): ActTarget {
  let name = "";
  try {
    name = computeAccessibleName(element);
  } catch {
    name = "";
  }
  const target: ActTarget = { ref, role: roleOf(element) || "generic", name: cap(name, 100) };
  const confirm = element.closest(`[${CONFIRM_ATTR}]`);
  if (confirm) {
    target.confirm = true;
    const request = confirm.getAttribute(CONFIRM_ATTR)?.trim();
    if (request) target.request = cap(request, 200);
  }
  return target;
}

function visible(element: Element, root: Element): boolean {
  for (let e: Element | null = element; e && e !== root.parentElement; e = e.parentElement)
    if (isHidden(e)) return false;
  return true;
}

const FOCUSABLE =
  "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable=''],[contenteditable=true]";

/** Whether the person's keyboard focus is already in this tile: its document has focus and the
 * focused element is under `root` (a frame's body, or a host tile's root). */
function personInTile(root: Element): boolean {
  const doc = root.ownerDocument;
  return doc.hasFocus() && !!doc.activeElement && root.contains(doc.activeElement);
}

/** The modifiers a synthetic key event carries. Set by the driver, never read from a person's event. */
type Modifiers = { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean };
const NO_MODIFIERS: Modifiers = { shift: false, ctrl: false, alt: false, meta: false };

/** `Shift+Tab` → `Tab` with shift. Unknown modifier names are part of the key. */
export function parseKey(spec: string): { key: string; modifiers: Modifiers } {
  const parts = spec.split("+");
  const key = parts.length > 1 && parts[parts.length - 1] === "" ? "+" : parts.pop()!;
  const modifiers = { ...NO_MODIFIERS };
  for (const part of parts.filter(Boolean)) {
    const m = part.toLowerCase();
    if (m === "shift") modifiers.shift = true;
    else if (m === "control" || m === "ctrl") modifiers.ctrl = true;
    else if (m === "alt" || m === "option") modifiers.alt = true;
    else if (m === "meta" || m === "cmd" || m === "command") modifiers.meta = true;
  }
  return { key, modifiers };
}

const KEY_CODES: Record<string, string> = {
  Enter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  " ": "Space",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};
function codeOf(key: string): string {
  if (KEY_CODES[key]) return KEY_CODES[key];
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return key.length === 1 ? "" : key;
}

class Dispatcher {
  /** True while this module moves focus or dispatches, so the focus it causes is not the person's. */
  busy = false;
  constructor(readonly win: Window & typeof globalThis) {}

  private fire(element: EventTarget, event: Event): boolean {
    const was = this.busy;
    this.busy = true;
    try {
      return element.dispatchEvent(event);
    } finally {
      this.busy = was;
    }
  }

  focus(element: HTMLElement) {
    const was = this.busy;
    this.busy = true;
    try {
      element.focus({ preventScroll: true });
    } finally {
      this.busy = was;
    }
  }

  private pointerInit(element: Element, buttons: number): PointerEventInit {
    const rect = element.getBoundingClientRect();
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: this.win,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      button: 0,
      buttons,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
  }

  private pointer(element: Element, type: string, buttons: number, bubbles = true): boolean {
    const init = { ...this.pointerInit(element, buttons), bubbles };
    const Ctor = this.win.PointerEvent ?? this.win.MouseEvent;
    return this.fire(element, new Ctor(type, init));
  }

  private mouse(element: Element, type: string, buttons: number, bubbles = true): boolean {
    const init = { ...this.pointerInit(element, buttons), bubbles, detail: 1 };
    return this.fire(element, new this.win.MouseEvent(type, init));
  }

  hover(element: Element) {
    this.pointer(element, "pointerover", 0);
    this.pointer(element, "pointerenter", 0, false);
    this.mouse(element, "mouseover", 0);
    this.mouse(element, "mouseenter", 0, false);
    this.pointer(element, "pointermove", 0);
    this.mouse(element, "mousemove", 0);
  }

  /** The click sequence without focusing anything: the person's focus stays where it is. */
  click(element: Element) {
    this.hover(element);
    if (this.pointer(element, "pointerdown", 1)) this.mouse(element, "mousedown", 1);
    this.pointer(element, "pointerup", 0);
    this.mouse(element, "mouseup", 0);
    this.mouse(element, "click", 0);
  }

  key(element: Element, type: "keydown" | "keypress" | "keyup", key: string, modifiers: Modifiers) {
    return this.fire(
      element,
      new this.win.KeyboardEvent(type, {
        key,
        code: codeOf(key),
        bubbles: true,
        cancelable: true,
        composed: true,
        view: this.win,
        shiftKey: modifiers.shift,
        ctrlKey: modifiers.ctrl,
        altKey: modifiers.alt,
        metaKey: modifiers.meta,
      }),
    );
  }

  input(element: Element, type: "beforeinput" | "input", inputType: string, data: string | null) {
    const Ctor = this.win.InputEvent ?? this.win.Event;
    return this.fire(
      element,
      new Ctor(type, {
        bubbles: true,
        cancelable: type === "beforeinput",
        composed: true,
        inputType,
        data,
      }),
    );
  }

  change(element: Element) {
    this.fire(element, new this.win.Event("change", { bubbles: true }));
  }

  /** Sets a form control's value through its prototype's setter, so React notices. */
  setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
    const proto = Object.getPrototypeOf(element) as object;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
  }
}

type Editable = HTMLInputElement | HTMLTextAreaElement;

function editableOf(
  element: Element,
  win: Window & typeof globalThis,
): Editable | HTMLElement | null {
  if (element instanceof win.HTMLTextAreaElement) return element;
  if (element instanceof win.HTMLInputElement) {
    const type = (element.type || "text").toLowerCase();
    return [
      "checkbox",
      "radio",
      "button",
      "submit",
      "reset",
      "image",
      "file",
      "hidden",
      "range",
      "color",
    ].includes(type)
      ? null
      : element;
  }
  if ((element as HTMLElement).isContentEditable) return element as HTMLElement;
  const inner = element.querySelector("input,textarea,[contenteditable=''],[contenteditable=true]");
  return inner ? editableOf(inner, win) : null;
}

/**
 * Watches for the person during a fill, on the field itself (no document-wide listener): trusted
 * input, a press or focus on that field. Focus leaving it is not the person taking over: they
 * may be typing in a chat while the agent fills the tile.
 */
function watchPerson(field: Element, dispatcher: Dispatcher) {
  let person = false;
  const mark = (event: Event) => {
    if (!event.isTrusted) return;
    if (event.type === "focusin" && dispatcher.busy) return;
    person = true;
  };
  const types = ["keydown", "beforeinput", "input", "paste", "pointerdown", "mousedown", "focusin"];
  for (const type of types) field.addEventListener(type, mark, true);
  return {
    get yielded() {
      return person;
    },
    dispose() {
      for (const type of types) field.removeEventListener(type, mark, true);
    },
  };
}

function chunks(text: string, timing: Timing): { steps: string[]; delay: number } {
  if (text.length <= timing.charLimit) return { steps: Array.from(text), delay: timing.charMs };
  const steps = text.match(/\S+\s*|\s+/g) ?? [text];
  return { steps, delay: Math.min(timing.charMs * 3, timing.longTextMs / steps.length) };
}

/**
 * The tile's own scroll container for `from`: its nearest scrollable ancestor (itself included)
 * under `root`, else the frame's document when `root` is that document's body. Null when only
 * something outside the tile could scroll: a host tile never scrolls the app around it.
 */
function tileScroller(from: Element | null, root: Element): Element | null {
  const doc = root.ownerDocument;
  for (
    let e: Element | null = from ?? root;
    e && (e === root || root.contains(e));
    e = e.parentElement
  ) {
    const style = doc.defaultView!.getComputedStyle(e);
    if (/(auto|scroll)/.test(style.overflowY) && e.scrollHeight > e.clientHeight) return e;
  }
  return root === doc.body ? (doc.scrollingElement ?? doc.documentElement) : null;
}

/** Scrolls `element` into its tile scroller's view (`center`, or just enough for `nearest`),
 *  moving nothing outside the tile. */
function scrollWithin(
  element: Element,
  root: Element,
  block: "center" | "nearest",
  smooth = false,
) {
  const scroller = tileScroller(element.parentElement, root);
  if (!scroller) return;
  const doc = root.ownerDocument;
  const page = scroller === doc.scrollingElement || scroller === doc.documentElement;
  const view = page
    ? { top: 0, bottom: doc.defaultView!.innerHeight }
    : scroller.getBoundingClientRect();
  const at = element.getBoundingClientRect();
  const by =
    block === "center"
      ? at.top + at.height / 2 - (view.top + view.bottom) / 2
      : at.top < view.top
        ? at.top - view.top
        : at.bottom > view.bottom
          ? at.bottom - view.bottom
          : 0;
  if (Math.round(by) !== 0)
    scroller.scrollBy?.({ top: Math.round(by), behavior: smooth ? "smooth" : "auto" });
}

/** Whether `element` is drawn where the person can see its tile: laid out (not in a background
 *  tab's hidden body or a hidden frame) in a visible document. */
function onScreen(element: Element): boolean {
  return element.ownerDocument.visibilityState !== "hidden" && element.getClientRects().length > 0;
}

/** Runs one action under `root`. Never throws for a page's misbehaviour. */
export async function act(
  root: Element,
  refs: RefRegistry,
  op: ActOp,
  env: ActEnv = {},
): Promise<ActResult> {
  const doc = root.ownerDocument;
  const win = doc.defaultView as Window & typeof globalThis;
  watchPersonInput(doc);
  const timing: Timing = { ...HUMAN_TIMING, ...env.timing };
  const sleep = env.sleep ?? realSleep;
  if (!ACTIONS.includes(op.action))
    return { status: "invalid", message: `unknown action ${String(op.action)}` };
  const needsRef = op.action !== "press" && !(op.action === "scroll" && op.direction);
  if (needsRef && op.ref === undefined)
    return { status: "invalid", message: `${op.action} needs a ref from tile_read's elements` };
  let element: Element | null = null;
  if (op.ref !== undefined) {
    element = refs.resolve(op.ref, root);
    if (!element || !visible(element, root)) return { ...STALE };
  }
  const ref = op.ref ?? "";
  const dispatcher = new Dispatcher(win);
  const keyTarget = element ?? (root.contains(doc.activeElement) ? doc.activeElement! : root);
  const target = element ? targetOf(element, ref) : undefined;
  const acts = op.action !== "hover" && op.action !== "scroll" && op.action !== "show";
  const confirmControl = (element ?? (op.action === "press" ? keyTarget : null))?.closest(
    `[${CONFIRM_ATTR}]`,
  );
  if (acts && confirmControl && !op.confirmAllowed)
    return { status: "confirm", target: target ?? targetOf(keyTarget, ref) };
  if (op.action === "scroll") {
    // Only the agent the person is talking to scrolls their view, and their hand wins even then.
    if (!op.mayDrive)
      return { status: "refused", reason: "not-talking-to", ...(target ? { target } : {}) };
    if ((env.personActive ?? personActiveIn)(root))
      return { status: "yielded", reason: "person-active", ...(target ? { target } : {}) };
  }
  // A field the person took stays theirs: no agent fills, picks or presses it again.
  const typedField = element && op.action === "type" ? editableOf(element, win) : null;
  const taken = [element, typedField].some((e) => !!e && !!env.owners?.owns(e));
  if (acts && taken && (op.action === "type" || op.action === "select" || op.action === "click")) {
    env.onStep?.("yielded", element);
    return { status: "yielded", reason: "person-editing", target: target!, typed: 0 };
  }

  const outlined = element ?? (op.action === "press" ? keyTarget : null);
  // In a tile the person sees, the target comes into view, inside the tile only; their hand wins.
  if (
    outlined &&
    outlined !== root &&
    op.action !== "scroll" &&
    onScreen(outlined) &&
    !(env.personActive ?? personActiveIn)(root)
  ) {
    const reduced = !!win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    scrollWithin(outlined, root, "center", !reduced);
    // A person points at a target once it stops moving: the smooth scroll lands first.
    if (!reduced) await cameToRest(outlined, win);
  }
  const unhighlight = outlined && outlined !== root ? env.highlight?.(outlined) : undefined;
  const at = outlined && outlined !== root ? outlined : null;
  const step: StepReport = (name, on, progress) => env.onStep?.(name, on, progress);
  try {
    if (at) {
      step("moving", at);
      // The outline's time, and the cursor's arrival (at most a cap), then a hand's settle.
      const arrival = env.arrived
        ? Promise.race([env.arrived(), sleep(timing.arriveCapMs)]).then(() =>
            sleep(timing.pressSettleMs),
          )
        : Promise.resolve();
      await Promise.all([sleep(timing.highlightMs), arrival]);
    }
    if (env.paused?.()) return { status: "paused", target, typed: 0 };
    step("acting", at);
    // A click lands after its press shows at the cursor.
    if (at && env.arrived && op.action === "click") await sleep(timing.pressLeadMs);
    switch (op.action) {
      case "hover":
        dispatcher.hover(element!);
        break;
      case "show":
        // Pointing only: the target came into view and is outlined; nothing is dispatched.
        break;
      case "click":
        dispatcher.click(element!);
        break;
      case "scroll": {
        if (element && !op.direction) {
          scrollWithin(element, root, "center");
        } else {
          const container = tileScroller(element, root);
          const by = Math.round((container?.clientHeight || win.innerHeight || 600) * 0.8);
          container?.scrollBy?.({ top: op.direction === "up" ? -by : by });
        }
        break;
      }
      case "select": {
        const answer = selectOption(element!, String(op.option ?? ""), dispatcher, win, refs);
        if (answer) return { status: "invalid", message: answer, target };
        break;
      }
      case "press":
        if (!press(keyTarget, String(op.key ?? ""), dispatcher, doc, win, personInTile(root)))
          return { status: "refused", reason: "needs-focus", target };
        break;
      case "type": {
        const field = editableOf(element!, win);
        if (!field) return { status: "invalid", message: "that element takes no text", target };
        // A contenteditable takes text only focused: never focus it away from the person.
        const control =
          field instanceof win.HTMLInputElement || field instanceof win.HTMLTextAreaElement;
        if (!control && !personInTile(root))
          return { status: "refused", reason: "needs-focus", target };
        const total = Array.from(String(op.text ?? "")).length;
        const typed = await typeInto(
          field,
          String(op.text ?? ""),
          op,
          dispatcher,
          doc,
          win,
          timing,
          sleep,
          (count) => step("acting", at, { typed: count, total }),
          env.paused,
        );
        if (typed.paused) return { status: "paused", target, typed: typed.count };
        if (typed.yielded) {
          env.owners?.take(field);
          step("yielded", at, { typed: typed.count, total });
          return {
            status: "yielded",
            reason: "person-editing",
            target: target!,
            typed: typed.count,
          };
        }
        env.owners?.watch(field);
        await sleep(timing.settleMs);
        step("done", at, { typed: typed.count, total });
        return { status: "ok", target, typed: typed.count };
      }
    }
    await sleep(timing.settleMs);
    step("done", at);
    return target ? { status: "ok", target } : { status: "ok" };
  } finally {
    unhighlight?.();
  }
}

/** Resolves once `element` holds still for two frames (a smooth scroll landed), or after `capMs`. */
function cameToRest(element: Element, win: Window, capMs = 900): Promise<void> {
  if (typeof win.requestAnimationFrame !== "function") return Promise.resolve();
  return new Promise((resolve) => {
    const until = Date.now() + capMs;
    let last = "";
    let still = 0;
    const check = () => {
      const r = element.getBoundingClientRect();
      const now = `${r.left},${r.top}`;
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= 2 || Date.now() > until) resolve();
      else win.requestAnimationFrame(check);
    };
    win.requestAnimationFrame(check);
  });
}

function selectOption(
  element: Element,
  wanted: string,
  dispatcher: Dispatcher,
  win: Window & typeof globalThis,
  refs: RefRegistry,
): string | null {
  const norm = (s: string | null | undefined) =>
    (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const want = norm(wanted);
  const select =
    element instanceof win.HTMLSelectElement ? element : element.querySelector("select");
  if (select) {
    const options = Array.from(select.options);
    const option =
      options.find((o) => norm(o.label || o.textContent) === want) ??
      options.find((o) => norm(o.value) === want);
    if (!option)
      return `no option ${wanted}; options: ${options.map((o) => (o.label || o.textContent || o.value).trim()).join(", ")}`;
    if (option.disabled) return `${wanted} is disabled`;
    dispatcher.setValue(select, option.value);
    dispatcher.input(select, "input", "insertReplacementText", null);
    dispatcher.change(select);
    return null;
  }
  // An ARIA listbox or combobox: click the option with that name, in it or in the popup it controls.
  const doc = element.ownerDocument;
  const scopes: Element[] = [element];
  for (const id of `${element.getAttribute("aria-controls") ?? ""} ${element.getAttribute("aria-owns") ?? ""}`
    .split(/\s+/)
    .filter(Boolean)) {
    const popup = doc.getElementById(id);
    if (popup) scopes.push(popup);
  }
  const options = scopes.flatMap((s) => Array.from(s.querySelectorAll("[role=option]")));
  const option = options.find((o) => {
    let name = "";
    try {
      name = computeAccessibleName(o);
    } catch {
      name = o.textContent ?? "";
    }
    return norm(name) === want || norm(o.getAttribute("data-value")) === want;
  });
  if (!option) return `no option ${wanted} in that ${roleOf(element) || "element"}`;
  refs.refFor(option);
  dispatcher.click(option);
  return null;
}

function tabbables(doc: Document): HTMLElement[] {
  return Array.from(doc.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (e) => e.tabIndex >= 0 && !(e as HTMLButtonElement).disabled && !isHidden(e),
  );
}

/** Presses `spec` on `target`. False, with nothing sent, for a Tab while the person's focus is
 * outside the tile: moving focus there would take it from them. */
function press(
  target: Element,
  spec: string,
  dispatcher: Dispatcher,
  doc: Document,
  win: Window & typeof globalThis,
  mayMoveFocus: boolean,
): boolean {
  const { key, modifiers } = parseKey(spec || "Enter");
  if (key === "Tab" && !mayMoveFocus) return false;
  const proceed = dispatcher.key(target, "keydown", key, modifiers);
  const printable = key.length === 1 && !modifiers.ctrl && !modifiers.meta;
  if (proceed && (printable || key === "Enter")) dispatcher.key(target, "keypress", key, modifiers);
  if (proceed) {
    const field = editableOf(target, win);
    if (key === "Tab") {
      const list = tabbables(doc);
      const at = list.indexOf(target as HTMLElement);
      const next = list[(at + (modifiers.shift ? -1 : 1) + list.length) % list.length];
      if (next) dispatcher.focus(next);
    } else if (key === "Enter") {
      const form = (target as HTMLInputElement).form;
      if (field && form && field instanceof win.HTMLInputElement) {
        if (typeof form.requestSubmit === "function") form.requestSubmit();
        else form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
      } else if (
        target.matches(
          "button,a[href],[role=button],[role=link],[role=menuitem],[role=option],[role=tab]",
        )
      ) {
        dispatcher.click(target);
      }
    } else if (
      key === " " &&
      target.matches(
        "button,[role=button],[role=checkbox],[role=switch],input[type=checkbox],input[type=radio]",
      )
    ) {
      dispatcher.click(target);
    } else if (printable && field) {
      insertChar(field, key, dispatcher, win);
    }
  }
  dispatcher.key(target, "keyup", key, modifiers);
  return true;
}

function insertChar(
  field: Editable | HTMLElement,
  ch: string,
  dispatcher: Dispatcher,
  win: Window & typeof globalThis,
) {
  if (!dispatcher.input(field, "beforeinput", "insertText", ch)) return;
  if (field instanceof win.HTMLInputElement || field instanceof win.HTMLTextAreaElement) {
    dispatcher.setValue(field, field.value + ch);
  } else {
    const doc = field.ownerDocument;
    const selection = doc.getSelection();
    if (selection) {
      selection.selectAllChildren(field);
      selection.collapseToEnd();
    }
    const inserted =
      typeof doc.execCommand === "function" && doc.queryCommandSupported?.("insertText")
        ? doc.execCommand("insertText", false, ch)
        : false;
    if (!inserted) field.append(doc.createTextNode(ch));
  }
  dispatcher.input(field, "input", "insertText", ch);
}

async function typeInto(
  field: Editable | HTMLElement,
  text: string,
  op: ActOp,
  dispatcher: Dispatcher,
  doc: Document,
  win: Window & typeof globalThis,
  timing: Timing,
  sleep: (ms: number) => Promise<void>,
  onTyped: (count: number) => void = () => {},
  paused: () => boolean = () => false,
): Promise<{ count: number; yielded: boolean; paused?: true }> {
  const watch = watchPerson(field, dispatcher);
  let count = 0;
  try {
    // A form control takes its value and events unfocused. A contenteditable needs the caret;
    // `act` reaches here for one only when the person's focus is already in this tile.
    const control =
      field instanceof win.HTMLInputElement || field instanceof win.HTMLTextAreaElement;
    if (!control && doc.activeElement !== field) dispatcher.focus(field);
    if (watch.yielded) return { count, yielded: true };
    if (!op.append) {
      const isControl =
        field instanceof win.HTMLInputElement || field instanceof win.HTMLTextAreaElement;
      const current = isControl ? (field as Editable).value : field.textContent;
      if (current) {
        if (isControl) dispatcher.setValue(field as Editable, "");
        else field.textContent = "";
        dispatcher.input(field, "input", "deleteContentBackward", null);
      }
    }
    const instant = op.pace === "instant";
    const { steps, delay } = chunks(text, timing);
    for (const step of steps) {
      if (watch.yielded) return { count, yielded: true };
      for (const ch of Array.from(step)) {
        if (paused()) return { count, yielded: false, paused: true };
        const key = ch === "\n" ? "Enter" : ch;
        if (dispatcher.key(field, "keydown", key, NO_MODIFIERS)) {
          dispatcher.key(field, "keypress", key, NO_MODIFIERS);
          insertChar(field, ch, dispatcher, win);
        }
        dispatcher.key(field, "keyup", key, NO_MODIFIERS);
        count++;
      }
      onTyped(count);
      if (!instant) await sleep(delay);
    }
    if (watch.yielded) return { count, yielded: true };
    dispatcher.change(field);
    if (op.submit) press(field, "Enter", dispatcher, doc, win, false);
    return { count, yielded: false };
  } finally {
    watch.dispose();
  }
}
