// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const nav = readFileSync(
  join(process.cwd(), "codesense-docs/getting-started/content/_shared/nav.js"),
  "utf8",
);

let post: ReturnType<typeof vi.spyOn>;
let removeListeners: (() => void) | undefined;

/** Each run's nav.js listens on the window and document: remove them after, so runs stay apart. */
function trackListeners() {
  const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation(
      (
        type: string,
        handler: EventListenerOrEventListenerObject,
        opts?: boolean | AddEventListenerOptions,
      ) => {
        added.push([target, type, handler as EventListener]);
        add(type, handler as EventListener, opts);
      },
    );
  }
  removeListeners = () => added.forEach(([t, type, h]) => t.removeEventListener(type, h));
}

function mount({ inCodesense = true }: { inCodesense?: boolean } = {}) {
  document.body.innerHTML = '<nav class="cs-topnav" data-cs-nav></nav>';
  (window as unknown as { __codesenseProxy?: unknown }).__codesenseProxy = inCodesense
    ? { token: "t" }
    : undefined;
  post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  trackListeners();
  window.eval(nav);
}
const state = (history: unknown) =>
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window,
      data: { type: "codesense:page-history-state", history },
    }),
  );
const button = (op: string) =>
  document.querySelector<HTMLButtonElement>(`[data-cs-history-op="${op}"]`)!;
const group = () => document.querySelector<HTMLElement>("[data-cs-history]")!;
const cmd = (key: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", {
    key,
    metaKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.dispatchEvent(e);
  return e;
};

beforeEach(() => {
  vi.stubGlobal("navigator", { platform: "MacIntel" });
});
afterEach(() => {
  removeListeners?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("asks the host for its tab's history, and draws no ‹ › until it answers with one", () => {
  mount();
  expect(post).toHaveBeenCalledWith(
    { token: "t", type: "codesense:page-history", op: "state" },
    "*",
  );
  expect(group().hidden).toBe(true);
  state(null);
  expect(group().hidden).toBe(true);
});

it("draws ‹ › from the history it is told, each enabled only when it can step", () => {
  mount();
  state({ canBack: true, canForward: false });
  expect(group().hidden).toBe(false);
  expect(button("back").disabled).toBe(false);
  expect(button("forward").disabled).toBe(true);
  state({ canBack: true, canForward: true });
  expect(button("forward").disabled).toBe(false);
});

it("steps the history from ‹ and ›, and not from a disabled one", () => {
  mount();
  state({ canBack: true, canForward: false });
  post.mockClear();
  button("forward").click();
  expect(post).not.toHaveBeenCalled();
  button("back").click();
  expect(post).toHaveBeenCalledWith(
    { token: "t", type: "codesense:page-history", op: "back" },
    "*",
  );
});

it("takes ⌘[ and ⌘] while it has a history, so the app's own never see them", () => {
  mount();
  state({ canBack: true, canForward: true });
  post.mockClear();
  expect(cmd("[").defaultPrevented).toBe(true);
  expect(cmd("]").defaultPrevented).toBe(true);
  expect(post.mock.calls.map(([m]: unknown[]) => (m as { op: string }).op)).toEqual([
    "back",
    "forward",
  ]);
});

it("takes the chord at an end of the history without stepping", () => {
  mount();
  state({ canBack: false, canForward: false });
  post.mockClear();
  expect(cmd("[").defaultPrevented).toBe(true);
  expect(post).not.toHaveBeenCalled();
});

it("leaves ⌘[ and ⌘] to the app with no history, and ignores other chords", () => {
  mount();
  state(null);
  expect(cmd("[").defaultPrevented).toBe(false);
  state({ canBack: true, canForward: true });
  expect(cmd("[", { shiftKey: true }).defaultPrevented).toBe(false);
  expect(cmd("k", { metaKey: false }).defaultPrevented).toBe(false);
});

it("does nothing outside CodeSense, in a plain browser", () => {
  mount({ inCodesense: false });
  expect(post).not.toHaveBeenCalled();
  expect(group().hidden).toBe(true);
  expect(cmd("[").defaultPrevented).toBe(false);
});

it("asks again while the host has not answered, and stops once it has", () => {
  vi.useFakeTimers();
  try {
    mount();
    expect(post).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(400);
    expect(post).toHaveBeenCalledTimes(2);
    state({ canBack: false, canForward: false });
    vi.advanceTimersByTime(4000);
    expect(post).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
