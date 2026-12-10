// SPDX-License-Identifier: MIT
/**
 * What an agent does to a tile, by ref: click, type, press, select, scroll, hover. Each action
 * dispatches the event sequence a person's input makes (pointer and mouse events with focus for a
 * click; keydown, keypress, beforeinput, input and keyup per character for typing; change at the
 * end) and sets values through the element's native setter, so React and plain listeners both
 * see the edit.
 *
 * - A ref that names nothing live under the root answers `stale`: the agent re-reads, nothing is
 *   guessed.
 * - A control marked `data-cs-confirm` is not touched unless the engine's confirm policy cleared
 *   this action (`confirmAllowed`); otherwise the answer is `confirm`, naming the control.
 * - Typing is paced so a person can watch it, unless `pace: "instant"`. If the person types into
 *   or focuses the field being filled, or moves focus elsewhere, typing stops at once, keeps what
 *   is there, and answers `yielded` (`person-editing`). The person's input is told apart by
 *   `isTrusted`: every event this module dispatches is untrusted.
 *
 * Works on any root element: a frame's body, or a host tile's own root.
 */
import type { RefRegistry } from "./refs";
import { CONFIRM_ATTR, cap, isHidden, roleOf } from "./snapshot";
import { computeAccessibleName } from "dom-accessibility-api";

const ACTIONS = ["click", "type", "press", "select", "scroll", "hover"] as const;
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
  | { status: "yielded"; reason: "person-editing"; target: ActTarget; typed: number };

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
};

const HUMAN_TIMING: Timing = {
  highlightMs: 300,
  charMs: 55,
  charLimit: 80,
  longTextMs: 4_000,
  settleMs: 60,
};

export type ActEnv = {
  timing?: Partial<Timing>;
  sleep?: (ms: number) => Promise<void>;
  /** Draws the outline on `element`; returns its removal. */
  highlight?: (element: Element) => () => void;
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

function focusTarget(element: Element): HTMLElement | null {
  const found = element.closest(FOCUSABLE) as HTMLElement | null;
  return found && !(found as HTMLButtonElement).disabled ? found : null;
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

  click(element: Element) {
    this.hover(element);
    const down = this.pointer(element, "pointerdown", 1);
    const mousedown = down && this.mouse(element, "mousedown", 1);
    if (mousedown) {
      const focusable = focusTarget(element);
      if (focusable) this.focus(focusable);
    }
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
 * Watches for the person during a fill: trusted input or focus on the field, or trusted focus
 * moving elsewhere that this module did not cause.
 */
function watchPerson(doc: Document, field: Element, dispatcher: Dispatcher) {
  let person = false;
  const onField = (target: EventTarget | null) =>
    target instanceof doc.defaultView!.Node && (target === field || field.contains(target));
  const mark = (event: Event) => {
    if (!event.isTrusted) return;
    if (event.type === "focusin") {
      if (!dispatcher.busy) person = true;
      return;
    }
    if (onField(event.target)) person = true;
  };
  const types = ["keydown", "beforeinput", "input", "paste", "pointerdown", "mousedown", "focusin"];
  for (const type of types) doc.addEventListener(type, mark, true);
  return {
    get yielded() {
      return person;
    },
    dispose() {
      for (const type of types) doc.removeEventListener(type, mark, true);
    },
  };
}

function chunks(text: string, timing: Timing): { steps: string[]; delay: number } {
  if (text.length <= timing.charLimit) return { steps: Array.from(text), delay: timing.charMs };
  const steps = text.match(/\S+\s*|\s+/g) ?? [text];
  return { steps, delay: Math.min(timing.charMs * 3, timing.longTextMs / steps.length) };
}

function scrollContainer(element: Element | null, doc: Document): Element {
  for (let e = element; e; e = e.parentElement) {
    const style = doc.defaultView!.getComputedStyle(e);
    if (/(auto|scroll)/.test(style.overflowY) && e.scrollHeight > e.clientHeight) return e;
  }
  return doc.scrollingElement ?? doc.documentElement;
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
  const acts = op.action !== "hover" && op.action !== "scroll";
  const confirmControl = (element ?? (op.action === "press" ? keyTarget : null))?.closest(
    `[${CONFIRM_ATTR}]`,
  );
  if (acts && confirmControl && !op.confirmAllowed)
    return { status: "confirm", target: target ?? targetOf(keyTarget, ref) };

  const outlined = element ?? (op.action === "press" ? keyTarget : null);
  if (outlined && outlined !== root && op.action !== "scroll" && "scrollIntoView" in outlined)
    (outlined as HTMLElement).scrollIntoView?.({ block: "nearest", inline: "nearest" });
  const unhighlight = outlined && outlined !== root ? env.highlight?.(outlined) : undefined;
  try {
    if (outlined && outlined !== root) await sleep(timing.highlightMs);
    switch (op.action) {
      case "hover":
        dispatcher.hover(element!);
        break;
      case "click":
        dispatcher.click(element!);
        break;
      case "scroll": {
        if (element && !op.direction) {
          (element as HTMLElement).scrollIntoView?.({ block: "center" });
        } else {
          const container = scrollContainer(element, doc);
          const by = Math.round((container.clientHeight || win.innerHeight || 600) * 0.8);
          container.scrollBy?.({ top: op.direction === "up" ? -by : by });
        }
        break;
      }
      case "select": {
        const answer = selectOption(element!, String(op.option ?? ""), dispatcher, win, refs);
        if (answer) return { status: "invalid", message: answer, target };
        break;
      }
      case "press":
        press(keyTarget, String(op.key ?? ""), dispatcher, doc, win);
        break;
      case "type": {
        const field = editableOf(element!, win);
        if (!field) return { status: "invalid", message: "that element takes no text", target };
        const typed = await typeInto(
          field,
          String(op.text ?? ""),
          op,
          dispatcher,
          doc,
          win,
          timing,
          sleep,
        );
        if (typed.yielded)
          return {
            status: "yielded",
            reason: "person-editing",
            target: target!,
            typed: typed.count,
          };
        await sleep(timing.settleMs);
        return { status: "ok", target, typed: typed.count };
      }
    }
    await sleep(timing.settleMs);
    return target ? { status: "ok", target } : { status: "ok" };
  } finally {
    unhighlight?.();
  }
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
    dispatcher.focus(select);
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

function press(
  target: Element,
  spec: string,
  dispatcher: Dispatcher,
  doc: Document,
  win: Window & typeof globalThis,
) {
  const { key, modifiers } = parseKey(spec || "Enter");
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
): Promise<{ count: number; yielded: boolean }> {
  const watch = watchPerson(doc, field, dispatcher);
  let count = 0;
  try {
    if (doc.activeElement !== field) dispatcher.focus(field);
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
        const key = ch === "\n" ? "Enter" : ch;
        if (dispatcher.key(field, "keydown", key, NO_MODIFIERS)) {
          dispatcher.key(field, "keypress", key, NO_MODIFIERS);
          insertChar(field, ch, dispatcher, win);
        }
        dispatcher.key(field, "keyup", key, NO_MODIFIERS);
        count++;
      }
      if (!instant) await sleep(delay);
    }
    if (watch.yielded) return { count, yielded: true };
    dispatcher.change(field);
    if (op.submit) press(field, "Enter", dispatcher, doc, win);
    return { count, yielded: false };
  } finally {
    watch.dispose();
  }
}
