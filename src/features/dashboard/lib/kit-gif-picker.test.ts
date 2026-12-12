// SPDX-License-Identifier: MIT
/**
 * `kit.chat.gifPicker` and `kit.chat.gifStage` (/kit/v1/chat.js), driven the way the Inbox pane drives them: a fake `act`
 * (the bridge) answers gifProvider, gifSearch, gifPicked and setUiState, and the spy on it is the consent guard: no
 * gifSearch or gifPicked call goes out before the person allows the provider.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KIT = join(process.cwd(), "src-tauri/src/http/routes/dashboard_kit");
const CHAT_JS = readFileSync(join(KIT, "chat.js"), "utf8");
const CHAT_CSS = readFileSync(join(KIT, "chat.css"), "utf8");

type Row = Record<string, any>;
type Act = (verb: string, args?: Row) => Promise<any>;
interface Picker {
  root: HTMLElement;
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  destroy(): void;
}
interface Stage {
  root: HTMLElement;
  alt(): string;
  media(): Row;
  remove(): void;
  clear(): void;
}
interface Chat {
  gifPicker(el: HTMLElement, options: Row): Picker;
  gifStage(el: HTMLElement, options: Row): Stage;
}
const chat = () => (window as unknown as { codesense: { kit: { chat: Chat } } }).codesense.kit.chat;

const candidate = (id: string, title = `GIF ${id}`, still = true): Row => ({
  provider: "giphy",
  id,
  title,
  url: `https://media.giphy.com/media/${id}/giphy.gif`,
  previewUrl: `https://media.giphy.com/media/${id}/giphy_s.gif`,
  width: 480,
  height: 270,
  autoLoads: false,
  ...(still ? { previewData: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" } : {}),
});

// The world the fake bridge answers from. `search` answers each gifSearch in turn (the last one repeats).
// `ui` is read with `in`, so `{ ui: undefined }` is a missing ui:gif rather than the allowed default.
function world(options: { provider?: string | Row; ui?: unknown; search?: Row[] } = {}) {
  const {
    provider = "giphy",
    search = [{ status: "ok", provider: "giphy", candidates: [candidate("a1"), candidate("a2")] }],
  } = options;
  const ui = "ui" in options ? options.ui : { consent: { giphy: true } };
  const state = { provider, ui, search: [...search] };
  const writes: Row[] = [];
  const act = vi.fn<Act>(async (verb, args = {}) => {
    if (verb === "gifProvider")
      return typeof state.provider === "string"
        ? { status: "ok", provider: state.provider }
        : state.provider;
    if (verb === "gifSearch")
      return state.search.length > 1 ? state.search.shift() : state.search[0];
    if (verb === "gifPicked") return { status: "ok" };
    if (verb === "setUiState") {
      writes.push(args);
      state.ui = { ...(state.ui as Row), ...(args.patch as Row) };
      return null;
    }
    throw new Error(`unexpected verb ${verb}`);
  });
  const uiState = vi.fn(async () => state.ui);
  const onStage = vi.fn();
  const onClose = vi.fn();
  const openSettings = vi.fn();
  const el = document.createElement("form");
  const anchor = document.createElement("button");
  el.append(anchor);
  document.body.append(el);
  const picker = chat().gifPicker(el, { act, uiState, onStage, onClose, openSettings, anchor });
  const calls = (verb: string) => act.mock.calls.filter(([v]) => v === verb);
  const $ = <T extends Element = HTMLElement>(selector: string) =>
    picker.root.querySelector<T & HTMLElement>(selector);
  const input = () => $<HTMLInputElement>(".gp-input")!;
  const type = (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const text = () => picker.root.querySelector(".gp-body")!.textContent ?? "";
  const button = (label: string) =>
    [...picker.root.querySelectorAll<HTMLButtonElement>(".gp-body button")].find(
      (b) => b.textContent?.trim() === label,
    );
  return {
    state,
    writes,
    act,
    uiState,
    onStage,
    onClose,
    openSettings,
    el,
    anchor,
    picker,
    calls,
    $,
    input,
    type,
    text,
    button,
  };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const pause = () => vi.advanceTimersByTimeAsync(400);
const key = (target: Element, name: string) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  (window as unknown as { codesense: unknown }).codesense = { kit: {} };
  new Function(CHAT_JS)();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelector("link[data-codesense-chat]")?.remove();
});

describe("kit.chat.gifPicker: open, search and pick", () => {
  it("opens with focus in the field, four starter chips and no search", async () => {
    const w = world();
    expect(w.picker.root.hidden).toBe(true);
    w.picker.open();
    await settle();
    expect(w.picker.root.hidden).toBe(false);
    expect(w.picker.root.getAttribute("role")).toBe("dialog");
    expect(w.anchor.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(w.input());
    expect([...w.picker.root.querySelectorAll(".gp-chip")].map((c) => c.textContent)).toEqual([
      "thumbs up",
      "thank you",
      "ship it",
      "on it",
    ]);
    expect(w.input().placeholder).toBe("Search GIPHY");
    expect(w.$(".gp-attr")!.textContent).toBe("Powered By GIPHY");
    expect(w.calls("gifSearch")).toHaveLength(0);
    expect(w.calls("gifProvider")).toHaveLength(1);
  });

  it("searches once, after two characters and a 400 ms pause, with the provider it asked consent for", async () => {
    const w = world();
    w.picker.open();
    await settle();
    w.type("s");
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.calls("gifSearch")).toHaveLength(0);
    w.type("sh");
    await vi.advanceTimersByTimeAsync(399);
    w.type("shi");
    await vi.advanceTimersByTimeAsync(399);
    w.type("ship");
    expect(w.calls("gifSearch")).toHaveLength(0);
    await pause();
    expect(w.calls("gifSearch")).toEqual([
      ["gifSearch", { query: "ship", limit: 10, provider: "giphy" }],
    ]);
  });

  it("shows skeleton cells while it searches, then the stills in a listbox", async () => {
    let answer!: (value: Row) => void;
    const w = world();
    w.act.mockImplementationOnce(async () => ({ status: "ok", provider: "giphy" }));
    w.picker.open();
    await settle();
    w.act.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    w.type("cat");
    await pause();
    expect(w.picker.root.querySelectorAll(".gp-cell.skel")).toHaveLength(10);
    expect(w.$(".gp-now")!.textContent).toBe("Searching GIPHY…");
    answer({
      status: "ok",
      provider: "giphy",
      candidates: [candidate("c1"), candidate("c2", "No still", false)],
    });
    await settle();
    const grid = w.$(".gp-grid[role=listbox]")!;
    expect(grid.tabIndex).toBe(0);
    const cells = grid.querySelectorAll("[role=option]");
    expect(cells).toHaveLength(2);
    expect(cells[0].querySelector("img")!.getAttribute("src")).toMatch(/^data:image\/gif/);
    // A still that is missing (or fails to draw) is an empty tile, never an error.
    expect(cells[1].classList.contains("failed")).toBe(true);
    expect(cells[1].querySelector("img")).toBeNull();
    cells[0].querySelector("img")!.dispatchEvent(new Event("error"));
    expect(cells[0].classList.contains("failed")).toBe(true);
  });

  it("drops a stale search's answer", async () => {
    const answers: Array<(value: Row) => void> = [];
    const w = world();
    w.picker.open();
    await settle();
    w.act.mockImplementation(async (verb) =>
      verb === "gifSearch" ? new Promise((resolve) => answers.push(resolve)) : { status: "ok" },
    );
    w.type("cat");
    await pause();
    w.type("dog");
    await pause();
    expect(answers).toHaveLength(2);
    answers[1]({ status: "ok", provider: "giphy", candidates: [candidate("dog1", "Dog")] });
    await settle();
    answers[0]({
      status: "ok",
      provider: "giphy",
      candidates: [candidate("cat1", "Cat"), candidate("cat2")],
    });
    await settle();
    expect(
      [...w.picker.root.querySelectorAll("[role=option]")].map((c) => c.getAttribute("aria-label")),
    ).toEqual(["Dog"]);
  });

  it("a starter chip fills the field and searches at once", async () => {
    const w = world();
    w.picker.open();
    await settle();
    w.button("ship it")!.click();
    await settle();
    expect(w.input().value).toBe("ship it");
    expect(w.calls("gifSearch")).toEqual([
      ["gifSearch", { query: "ship it", limit: 10, provider: "giphy" }],
    ]);
  });

  it("the grid is one Tab stop: the arrows move the ring, the footer names the GIF, Enter stages it", async () => {
    const titles = ["One", "Two", "Three", "Four", "Five"];
    const w = world({
      search: [
        {
          status: "ok",
          provider: "giphy",
          candidates: titles.map((t, i) => candidate(`g${i}`, t)),
        },
      ],
    });
    w.picker.open();
    await settle();
    w.type("count");
    await pause();
    const grid = w.$(".gp-grid")!;
    grid.focus();
    expect(grid.getAttribute("aria-activedescendant")).toBe(
      grid.querySelector("[role=option]")!.id,
    );
    expect(w.$(".gp-now")!.textContent).toBe("One · Enter add · Esc close");
    key(grid, "ArrowRight");
    key(grid, "ArrowDown");
    const active = () => grid.querySelector(`#${grid.getAttribute("aria-activedescendant")}`)!;
    expect(active().getAttribute("aria-label")).toBe("Five");
    expect(active().getAttribute("aria-selected")).toBe("true");
    key(grid, "ArrowDown");
    expect(active().getAttribute("aria-label")).toBe("Five");
    key(grid, "Home");
    expect(active().getAttribute("aria-label")).toBe("One");
    key(grid, "End");
    key(grid, "ArrowUp");
    expect(active().getAttribute("aria-label")).toBe("Two");
    expect(grid.querySelectorAll("button, a, [tabindex]").length).toBe(0);
    key(grid, "Enter");
    await settle();
    expect(w.onStage).toHaveBeenCalledTimes(1);
    expect(w.onStage.mock.calls[0][0]).toMatchObject({
      provider: "giphy",
      id: "g1",
      alt: "Two",
      title: "Two",
    });
    expect(w.calls("gifPicked")).toEqual([["gifPicked", { provider: "giphy", id: "g1" }]]);
    expect(w.picker.isOpen()).toBe(false);
    expect(w.onClose).toHaveBeenLastCalledWith("pick");
  });

  it("a click stages the GIF and calls gifPicked once per pick; hover names it in the footer", async () => {
    const w = world();
    w.picker.open();
    await settle();
    w.type("cat");
    await pause();
    const cell = w.picker.root.querySelectorAll<HTMLElement>("[role=option]")[1];
    cell.dispatchEvent(new MouseEvent("mouseenter"));
    expect(w.$(".gp-now")!.textContent).toBe("GIF a2 · click to add");
    cell.click();
    await settle();
    expect(w.calls("gifPicked")).toEqual([["gifPicked", { provider: "giphy", id: "a2" }]]);
    // Picking again is another pick.
    w.picker.open();
    await settle();
    w.type("cat");
    await pause();
    w.picker.root.querySelector<HTMLElement>("[role=option]")!.click();
    await settle();
    expect(w.calls("gifPicked")).toHaveLength(2);
    expect(w.onStage).toHaveBeenCalledTimes(2);
  });

  it("describes the pick with its title, else the search it came from", async () => {
    const w = world({
      search: [
        {
          status: "ok",
          provider: "giphy",
          candidates: [candidate("t1", "Ship It Dog"), candidate("t2", "")],
        },
      ],
    });
    w.picker.open();
    await settle();
    w.type("  ship it ");
    await pause();
    const cells = () => w.picker.root.querySelectorAll<HTMLElement>("[role=option]");
    cells()[0]!.click();
    await settle();
    expect(w.onStage.mock.calls[0][0]).toMatchObject({ title: "Ship It Dog", alt: "Ship It Dog" });
    w.picker.open();
    await settle();
    w.type("ship it");
    await pause();
    cells()[1]!.click();
    await settle();
    expect(w.onStage.mock.calls[1][0]).toMatchObject({ title: "", alt: "ship it" });
  });

  it("Esc, × and a click outside close it and say why; a click on its own button does not count as outside", async () => {
    const w = world();
    w.picker.open();
    await settle();
    key(w.input(), "Escape");
    expect(w.picker.isOpen()).toBe(false);
    expect(w.onClose).toHaveBeenLastCalledWith("escape");
    expect(w.anchor.getAttribute("aria-expanded")).toBe("false");
    w.picker.open();
    await settle();
    w.$(".gp-close")!.click();
    expect(w.onClose).toHaveBeenLastCalledWith("close");
    w.picker.open();
    await settle();
    w.anchor.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(w.picker.isOpen()).toBe(true);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(w.picker.isOpen()).toBe(false);
    expect(w.onClose).toHaveBeenLastCalledWith("outside");
  });

  it("an answer that lands after it closed paints nothing and searches nothing", async () => {
    const w = world();
    w.picker.open();
    await settle();
    w.type("cat");
    w.picker.close();
    await pause();
    expect(w.calls("gifSearch")).toHaveLength(0);
  });

  // Each search spends a token from the bucket agents share: a held Enter, a second Enter or a second chip click asks once.
  const held = (w: ReturnType<typeof world>) => {
    const base = w.act.getMockImplementation()!;
    const waiting: (() => void)[] = [];
    w.act.mockImplementation((verb, args) =>
      verb === "gifSearch"
        ? new Promise((done) => waiting.push(() => done(base(verb, args))))
        : base(verb, args),
    );
    return () => waiting.splice(0).forEach((go) => go());
  };
  const enter = (w: ReturnType<typeof world>, repeat = false) =>
    w.input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true }));

  it("repeated Enter keydowns on one query send one search, in flight and once its results show", async () => {
    const w = world();
    w.picker.open();
    await settle();
    const release = held(w);
    w.input().value = "cat";
    enter(w);
    enter(w, true);
    enter(w, true);
    enter(w);
    release();
    await settle();
    expect(w.picker.root.querySelectorAll(".gp-grid [role=option]")).toHaveLength(2);
    enter(w);
    enter(w, true);
    await pause();
    expect(w.calls("gifSearch")).toEqual([
      ["gifSearch", { query: "cat", limit: 10, provider: "giphy" }],
    ]);
    w.input().value = "dog";
    enter(w);
    await settle();
    expect(w.calls("gifSearch")).toHaveLength(2);
  });

  it("a second click on a chip whose search is in flight sends nothing", async () => {
    const w = world();
    w.picker.open();
    await settle();
    const release = held(w);
    const chip = [...w.picker.root.querySelectorAll<HTMLButtonElement>(".gp-chip")].find(
      (b) => b.textContent === "ship it",
    )!;
    chip.click();
    chip.click();
    release();
    await settle();
    expect(w.calls("gifSearch")).toEqual([
      ["gifSearch", { query: "ship it", limit: 10, provider: "giphy" }],
    ]);
  });

  it("a query cut short while its search is in flight, then retyped, searches again and shows its results", async () => {
    const w = world();
    w.picker.open();
    await settle();
    const release = held(w);
    w.type("cat");
    await pause();
    expect(w.calls("gifSearch")).toHaveLength(1);
    w.type("c");
    await pause();
    w.type("cat");
    await pause();
    expect(w.calls("gifSearch")).toHaveLength(2);
    release();
    await settle();
    expect(w.picker.root.querySelectorAll(".gp-grid [role=option]")).toHaveLength(2);
  });
});

describe("kit.chat.gifPicker: consent", () => {
  it("asks before any keystroke, with Allow search focused, and sends nothing before Allow", async () => {
    const w = world({ ui: undefined });
    w.picker.open();
    await settle();
    expect(w.text()).toContain("Search GIFs with GIPHY?");
    expect(document.activeElement).toBe(w.button("Allow search"));
    expect(w.input().disabled).toBe(true);
    w.type("cats");
    await pause();
    w.$<HTMLInputElement>(".gp-input")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await pause();
    expect(w.calls("gifSearch")).toHaveLength(0);
    expect(w.calls("gifPicked")).toHaveLength(0);
    w.button("Allow search")!.click();
    await settle();
    expect(w.writes).toEqual([{ topic: "ui:gif", patch: { consent: { giphy: true } } }]);
    expect(w.input().disabled).toBe(false);
    expect(document.activeElement).toBe(w.input());
    w.type("cats");
    await pause();
    expect(w.calls("gifSearch")).toHaveLength(1);
  });

  it("Not now writes nothing, closes, and the next open asks again", async () => {
    const w = world({ ui: {} });
    w.picker.open();
    await settle();
    w.button("Not now")!.click();
    expect(w.picker.isOpen()).toBe(false);
    expect(w.onClose).toHaveBeenLastCalledWith("notNow");
    expect(w.writes).toEqual([]);
    w.picker.open();
    await settle();
    expect(w.text()).toContain("Search GIFs with GIPHY?");
    expect(w.calls("gifSearch")).toHaveLength(0);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["a string", "yes"],
    ["consent as an array", { consent: ["giphy"] }],
    ["a truthy non-true value", { consent: { giphy: "true" } }],
    ["another provider only", { consent: { klipy: true } }],
  ])("a %s ui:gif counts as not allowed", async (_name, ui) => {
    const w = world({ ui });
    w.picker.open();
    await settle();
    expect(w.text()).toContain("Search GIFs with GIPHY?");
    expect(w.input().disabled).toBe(true);
  });

  it("an unreadable ui:gif counts as not allowed", async () => {
    const w = world();
    w.uiState.mockRejectedValue(new Error("unavailable"));
    w.picker.open();
    await settle();
    expect(w.text()).toContain("Search GIFs with GIPHY?");
  });

  it("Allow keeps the other provider's answer: it reads the current map and writes it back whole", async () => {
    const w = world({ provider: "klipy", ui: { consent: { giphy: true }, other: 1 } });
    w.picker.open();
    await settle();
    expect(w.text()).toContain("Search GIFs with KLIPY?");
    expect(w.input().placeholder).toBe("Search KLIPY");
    expect(w.$(".gp-attr")!.textContent).toBe("Powered by KLIPY");
    // Another window allowed nothing new, but the map is read again at Allow.
    w.state.ui = { consent: { giphy: true } };
    w.button("Allow search")!.click();
    await settle();
    expect(w.uiState).toHaveBeenCalledTimes(2);
    expect(w.writes).toEqual([
      { topic: "ui:gif", patch: { consent: { giphy: true, klipy: true } } },
    ]);
  });

  it("when Settings switches the provider while it is open, the mismatch re-reads the provider and asks again", async () => {
    const w = world({
      search: [
        {
          status: "error",
          error: "badQuery",
          message: "Bad GIF search input: provider is not the active GIF provider.",
        },
      ],
    });
    w.picker.open();
    await settle();
    w.state.provider = "klipy";
    w.type("cat");
    await pause();
    expect(w.calls("gifSearch")).toEqual([
      ["gifSearch", { query: "cat", limit: 10, provider: "giphy" }],
    ]);
    expect(w.calls("gifProvider")).toHaveLength(2);
    expect(w.text()).toContain("Search GIFs with KLIPY?");
    expect(w.input().disabled).toBe(true);
    w.button("Allow search")!.click();
    await settle();
    w.state.search = [{ status: "ok", provider: "klipy", candidates: [candidate("k1")] }];
    w.type("cat");
    await pause();
    expect(w.calls("gifSearch").at(-1)).toEqual([
      "gifSearch",
      { query: "cat", limit: 10, provider: "klipy" },
    ]);
  });

  it("a switch to a provider already allowed searches it again at once", async () => {
    const w = world({
      ui: { consent: { giphy: true, klipy: true } },
      search: [
        { status: "error", error: "badQuery", message: "mismatch" },
        { status: "ok", provider: "klipy", candidates: [candidate("k1", "Klipy cat")] },
      ],
    });
    w.picker.open();
    await settle();
    w.state.provider = "klipy";
    w.type("cat");
    await pause();
    await settle();
    expect(w.calls("gifSearch").map(([, a]) => a!.provider)).toEqual(["giphy", "klipy"]);
    expect(w.picker.root.querySelector("[role=option]")!.getAttribute("aria-label")).toBe(
      "Klipy cat",
    );
  });
});

describe("kit.chat.gifPicker: states", () => {
  const opened = async (options: Parameters<typeof world>[0]) => {
    const w = world(options);
    w.picker.open();
    await settle();
    return w;
  };
  const failing = (error: string, extra: Row = {}) => ({
    search: [{ status: "error", error, message: `host says ${error}`, ...extra }],
  });
  // Typing in an inert state sends nothing.
  const typeAndWait = async (w: ReturnType<typeof world>, text: string) => {
    w.type(text);
    await pause();
    await settle();
  };

  it("noProvider from the provider read: Open Settings, the field inert, no search; the next open reads again", async () => {
    const w = await opened({ provider: { status: "error", error: "noProvider", message: "off" } });
    expect(w.text()).toContain("Turn on GIF search and add a key");
    expect(w.text()).toContain("Settings › Messaging › GIF search");
    expect(w.input().disabled).toBe(true);
    w.button("Open Settings")!.click();
    expect(w.openSettings).toHaveBeenCalledTimes(1);
    await typeAndWait(w, "cats");
    expect(w.calls("gifSearch")).toHaveLength(0);
    w.picker.close();
    w.state.provider = "giphy";
    w.picker.open();
    await settle();
    expect(w.calls("gifProvider")).toHaveLength(2);
    expect(w.input().disabled).toBe(false);
  });

  it("noProvider from a search (no key): Open Settings and the field stays inert", async () => {
    const w = await opened(failing("noProvider"));
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("Turn on GIF search and add a key");
    expect(w.button("Open Settings")).toBeDefined();
    await typeAndWait(w, "dogs");
    expect(w.calls("gifSearch")).toHaveLength(1);
  });

  it("invalidKey: the key was refused, with Open Settings, and typing sends nothing", async () => {
    const w = await opened(failing("invalidKey"));
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("The key was refused");
    expect(w.text()).toContain("GIPHY didn't accept the key");
    expect(w.button("Open Settings")).toBeDefined();
    await typeAndWait(w, "dogs");
    expect(w.calls("gifSearch")).toHaveLength(1);
  });

  it("mediaOff: the team's media is off, with no action, from the provider read before any search", async () => {
    const w = await opened({ provider: { status: "error", error: "mediaOff", message: "off" } });
    expect(w.text()).toContain("GIFs are off for this team");
    expect(w.text()).toContain("media.remote: off");
    expect(w.picker.root.querySelectorAll(".gp-body button")).toHaveLength(0);
    await typeAndWait(w, "cats");
    expect(w.calls("gifSearch")).toHaveLength(0);
  });

  it("keychainUnavailable names the provider whose key it couldn't read", async () => {
    const w = await opened({
      provider: "klipy",
      ui: { consent: { klipy: true } },
      search: [{ status: "error", error: "keychainUnavailable", message: "locked" }],
    });
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("Couldn't read your KLIPY key");
  });

  it("keychainUnavailable: Try again once; a second failure keeps the message with no button", async () => {
    const w = await opened(failing("keychainUnavailable"));
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("Couldn't read your GIPHY key");
    expect(w.input().disabled).toBe(true);
    await typeAndWait(w, "dogs");
    expect(w.calls("gifSearch")).toHaveLength(1);
    w.button("Try again")!.click();
    await settle();
    expect(w.calls("gifSearch")).toEqual([
      ["gifSearch", { query: "cats", limit: 10, provider: "giphy" }],
      ["gifSearch", { query: "cats", limit: 10, provider: "giphy" }],
    ]);
    expect(w.text()).toContain("Couldn't read your GIPHY key");
    expect(w.button("Try again")).toBeUndefined();
    await typeAndWait(w, "birds");
    expect(w.calls("gifSearch")).toHaveLength(2);
  });

  it("rateLimited: shows the wait from retryAfter, no retry button, and the field wakes when it ends", async () => {
    const w = await opened(failing("rateLimited", { retryAfter: 720 }));
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("GIF search limit reached");
    expect(w.text()).toContain("Try again in 12 min.");
    expect(w.picker.root.querySelectorAll(".gp-body button")).toHaveLength(0);
    await typeAndWait(w, "dogs");
    expect(w.calls("gifSearch")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(720_000);
    expect(w.input().disabled).toBe(false);
    w.state.search = [{ status: "ok", provider: "giphy", candidates: [candidate("a1")] }];
    await typeAndWait(w, "birds");
    expect(w.calls("gifSearch")).toHaveLength(2);
  });

  it("rateLimited: a short wait reads in seconds", async () => {
    const w = await opened(failing("rateLimited", { retryAfter: 42 }));
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("Try again in 42 s.");
  });

  describe("an inert state outlives a close", () => {
    const reopen = async (w: ReturnType<typeof world>) => {
      w.picker.close();
      w.picker.open();
      await settle();
    };

    it("invalidKey: a reopen shows the refusal again and sends nothing until Open Settings", async () => {
      const w = await opened(failing("invalidKey"));
      await typeAndWait(w, "cats");
      await reopen(w);
      expect(w.text()).toContain("The key was refused");
      expect(w.input().disabled).toBe(true);
      expect(w.input().value).toBe("cats");
      await typeAndWait(w, "dogs");
      expect(w.calls("gifSearch")).toHaveLength(1);
      w.button("Open Settings")!.click();
      w.state.search = [{ status: "ok", provider: "giphy", candidates: [candidate("a1")] }];
      await reopen(w);
      expect(w.input().disabled).toBe(false);
      await typeAndWait(w, "birds");
      expect(w.calls("gifSearch")).toHaveLength(2);
    });

    it("keychainUnavailable is not held: after a used Try again, a reopen starts fresh with the field live", async () => {
      const w = await opened(failing("keychainUnavailable"));
      await typeAndWait(w, "cats");
      w.button("Try again")!.click();
      await settle();
      expect(w.calls("gifSearch")).toHaveLength(2);
      expect(w.button("Try again")).toBeUndefined();
      w.state.search = [{ status: "ok", provider: "giphy", candidates: [candidate("a1")] }];
      await reopen(w);
      expect(w.text()).not.toContain("Couldn't read your GIPHY key");
      expect(w.input().disabled).toBe(false);
      expect(w.input().value).toBe("");
      await typeAndWait(w, "dogs");
      expect(w.calls("gifSearch")).toHaveLength(3);
    });

    it("mediaOff from a search is not held: a reopen starts fresh with the field live", async () => {
      const w = await opened(failing("mediaOff"));
      await typeAndWait(w, "cats");
      expect(w.text()).toContain("GIFs are off for this team");
      expect(w.input().disabled).toBe(true);
      w.state.search = [{ status: "ok", provider: "giphy", candidates: [candidate("a1")] }];
      await reopen(w);
      expect(w.text()).not.toContain("GIFs are off for this team");
      expect(w.input().disabled).toBe(false);
      await typeAndWait(w, "dogs");
      expect(w.calls("gifSearch")).toHaveLength(2);
    });

    it("rateLimited: a reopen shows the rest of the wait, and one after it ends searches", async () => {
      const w = await opened(failing("rateLimited", { retryAfter: 720 }));
      await typeAndWait(w, "cats");
      w.picker.close();
      await vi.advanceTimersByTimeAsync(360_000);
      w.picker.open();
      await settle();
      expect(w.text()).toContain("Try again in 6 min.");
      await typeAndWait(w, "dogs");
      expect(w.calls("gifSearch")).toHaveLength(1);
      w.picker.close();
      await vi.advanceTimersByTimeAsync(360_000);
      w.state.search = [{ status: "ok", provider: "giphy", candidates: [candidate("a1")] }];
      w.picker.open();
      await settle();
      expect(w.input().disabled).toBe(false);
      await typeAndWait(w, "birds");
      expect(w.calls("gifSearch")).toHaveLength(2);
    });

    it("a different provider from Settings releases it", async () => {
      const w = await opened({
        ...failing("invalidKey"),
        ui: { consent: { giphy: true, klipy: true } },
      });
      await typeAndWait(w, "cats");
      w.state.provider = "klipy";
      w.state.search = [{ status: "ok", provider: "klipy", candidates: [candidate("k1")] }];
      await reopen(w);
      expect(w.input().disabled).toBe(false);
      await typeAndWait(w, "birds");
      expect(w.calls("gifSearch").at(-1)![1]).toMatchObject({ query: "birds", provider: "klipy" });
    });
  });

  it("providerUnavailable: the draft is safe, Try again once, and typing goes on", async () => {
    const w = await opened(failing("providerUnavailable"));
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("GIPHY isn't answering");
    expect(w.text()).toContain("Your message is safe");
    w.button("Try again")!.click();
    await settle();
    expect(w.calls("gifSearch")).toHaveLength(2);
    expect(w.button("Try again")).toBeUndefined();
    await typeAndWait(w, "dogs");
    expect(w.calls("gifSearch")).toHaveLength(3);
  });

  it("badQuery with the same provider: Try different words, and typing goes on", async () => {
    const w = await opened(failing("badQuery"));
    await typeAndWait(w, "cats");
    expect(w.calls("gifProvider")).toHaveLength(2);
    expect(w.text()).toContain("Try different words");
    expect(w.input().disabled).toBe(false);
    await typeAndWait(w, "dogs");
    expect(w.calls("gifSearch")).toHaveLength(2);
  });

  it("no results: No GIFs for the query, the chips, and typing goes on", async () => {
    const w = await opened({ search: [{ status: "ok", provider: "giphy", candidates: [] }] });
    await typeAndWait(w, "shipit deploy friday");
    expect(w.text()).toContain("No GIFs for “shipit deploy friday”");
    expect(w.text()).toContain("Try fewer or different words.");
    expect(w.picker.root.querySelectorAll(".gp-body .gp-chip")).toHaveLength(4);
    await typeAndWait(w, "ship");
    expect(w.calls("gifSearch")).toHaveLength(2);
  });

  it("a refused call shows its reason, and typing goes on", async () => {
    const w = await opened({});
    w.act.mockImplementation(async (verb) => {
      if (verb === "gifSearch") throw new Error("denied: gifSearch requires the Inbox pane");
      return { status: "ok", provider: "giphy" };
    });
    await typeAndWait(w, "cats");
    expect(w.text()).toContain("denied: gifSearch requires the Inbox pane");
    expect(w.input().disabled).toBe(false);
  });

  it("without openSettings, the states name the Settings path with no button", async () => {
    const act = vi.fn<Act>(async () => ({ status: "error", error: "noProvider", message: "off" }));
    const el = document.createElement("div");
    document.body.append(el);
    const picker = chat().gifPicker(el, { act, uiState: {} });
    picker.open();
    await settle();
    expect(picker.root.textContent).toContain("Settings › Messaging › GIF search");
    expect(picker.root.querySelectorAll(".gp-body button")).toHaveLength(0);
  });

  it("never puts a key in the page: a key-shaped field in an answer reaches neither the DOM, a later verb nor the pick", async () => {
    const KEY = "FAKE".repeat(8);
    const w = await opened({
      provider: { status: "ok", provider: "giphy", apiKey: KEY, key: KEY },
      search: [
        {
          status: "ok",
          provider: "giphy",
          apiKey: KEY,
          candidates: [{ ...candidate("a1"), apiKey: KEY, key: KEY, api_key: KEY }],
        },
      ],
    });
    await typeAndWait(w, "cats");
    expect(document.documentElement.outerHTML).not.toContain(KEY);
    w.$(".gp-grid [role=option]")!.click();
    await settle();
    expect(w.calls("gifPicked")).toHaveLength(1);
    for (const [verb, args] of w.act.mock.calls)
      expect(JSON.stringify([verb, args])).not.toContain(KEY);
    const [pick] = w.onStage.mock.calls[0];
    expect(JSON.stringify(pick)).not.toContain(KEY);
    const box = document.createElement("div");
    document.body.append(box);
    const stage = chat().gifStage(box, { pick });
    expect(document.documentElement.outerHTML).not.toContain(KEY);
    expect(JSON.stringify(stage.media())).not.toContain(KEY);
  });
});

describe("kit.chat.gifStage", () => {
  const pick = {
    provider: "giphy",
    id: "a1",
    url: "https://media.giphy.com/media/a1/giphy.gif",
    title: "Ship It Dog",
    alt: "Ship It Dog",
    previewData: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
  };
  const staged = (extra: Row = {}) => {
    const box = document.createElement("div");
    const draft = document.createElement("textarea");
    box.append(draft);
    document.body.append(box);
    const onRemove = vi.fn();
    const onChange = vi.fn();
    const onDone = vi.fn();
    const boxKeys = vi.fn();
    box.addEventListener("keydown", boxKeys);
    const stage = chat().gifStage(box, { pick, onRemove, onChange, onDone, ...extra });
    const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
      stage.root.querySelector<T>(selector);
    const more = () => $<HTMLButtonElement>(".gs-more")!;
    const items = () => [...stage.root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const field = () => $<HTMLInputElement>(".gs-in");
    const startEdit = () => {
      more().click();
      items()[0]!.click();
      return field()!;
    };
    return {
      box,
      draft,
      stage,
      $,
      more,
      items,
      field,
      startEdit,
      onRemove,
      onChange,
      onDone,
      boxKeys,
    };
  };

  it("sits first in the box with the still, the description line and the attribution; no field, nothing required", () => {
    const s = staged();
    expect(s.box.firstElementChild).toBe(s.stage.root);
    expect(s.$(".gs-thumb img")!.getAttribute("src")).toBe(pick.previewData);
    expect(s.$(".gs-attr")!.textContent).toBe("Powered By GIPHY");
    expect(s.$(".gs-desc")!.textContent).toBe("Ship It Dog");
    expect(s.field()).toBeNull();
    expect(s.stage.root.textContent).not.toMatch(/required/i);
    expect(s.stage.root.getAttribute("role")).toBe("group");
    expect(s.stage.root.getAttribute("aria-label")).toBe("GIF to send: Ship It Dog");
    expect(s.stage.media()).toEqual({
      url: pick.url,
      alt: "Ship It Dog",
      provider: "giphy",
      providerId: "a1",
    });
    expect(s.stage.alt()).toBe("Ship It Dog");
  });

  it.each([
    ["a provider URL", "https://media.giphy.com/media/a1/giphy_s.gif"],
    ["a protocol-relative URL", "//media.giphy.com/media/a1/giphy_s.gif"],
    ["a non-image data: URL", "data:text/html,<b>hi</b>"],
    ["no still", undefined],
  ])(
    "draws only a data:image/ still: %s is the empty icon, with no <img>",
    (_label, previewData) => {
      const s = staged({ pick: { ...pick, previewData } });
      expect(s.stage.root.querySelector("img")).toBeNull();
      expect(s.stage.root.querySelector(".gs-thumb svg.gp-i")).not.toBeNull();
    },
  );

  it("a pick with no description still sends one: GIF", () => {
    const s = staged({ pick: { ...pick, title: "", alt: "" } });
    expect(s.$(".gs-desc")!.textContent).toBe("GIF");
    expect(s.stage.media().alt).toBe("GIF");
  });

  it("⋯ opens a menu with Edit description focused, the arrows move, and Esc closes it back to ⋯ without reaching the page", () => {
    const s = staged();
    expect(s.more().getAttribute("aria-haspopup")).toBe("menu");
    expect(s.more().getAttribute("aria-expanded")).toBe("false");
    expect(s.more().getAttribute("aria-label")).toBe("More for this GIF");
    s.more().click();
    expect(s.more().getAttribute("aria-expanded")).toBe("true");
    const menu = s.$('[role="menu"]')!;
    expect(menu.hidden).toBe(false);
    expect(s.items().map((b) => b.textContent)).toEqual(["Edit description", "Remove GIF"]);
    expect(document.activeElement).toBe(s.items()[0]);
    key(s.items()[0]!, "ArrowDown");
    expect(document.activeElement).toBe(s.items()[1]);
    key(s.items()[1]!, "ArrowDown");
    expect(document.activeElement).toBe(s.items()[0]);
    key(s.items()[0]!, "ArrowUp");
    expect(document.activeElement).toBe(s.items()[1]);
    key(s.items()[1]!, "Escape");
    expect(menu.hidden).toBe(true);
    expect(s.more().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(s.more());
    expect(s.boxKeys).not.toHaveBeenCalled();
  });

  it("a press outside closes the menu", () => {
    const s = staged();
    s.more().click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(s.$('[role="menu"]')!.hidden).toBe(true);
  });

  it("Edit description swaps the line for a field with the text selected; Enter saves and moves to the message", () => {
    const s = staged();
    const field = s.startEdit();
    expect(s.$('[role="menu"]')!.hidden).toBe(true);
    expect(document.activeElement).toBe(field);
    expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe("Ship It Dog");
    expect(field.getAttribute("aria-label")).toBe("Description");
    expect(s.$(".gs-desc")).toBeNull();
    expect(s.$(".gs-attr")!.textContent).toBe("Powered By GIPHY");
    expect(s.$(".gs-keys")!.textContent).toContain("save");
    field.value = "A dog ships it";
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    field.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(s.boxKeys).not.toHaveBeenCalled();
    expect(s.field()).toBeNull();
    expect(s.$(".gs-desc")!.textContent).toBe("A dog ships it");
    expect(s.stage.media().alt).toBe("A dog ships it");
    expect(s.stage.root.getAttribute("aria-label")).toBe("GIF to send: A dog ships it");
    expect(s.onChange).toHaveBeenLastCalledWith("A dog ships it");
    expect(s.onDone).toHaveBeenCalledTimes(1);
  });

  it("Esc cancels the edit without reaching the page", () => {
    const s = staged();
    const field = s.startEdit();
    field.value = "something else";
    key(field, "Escape");
    expect(s.boxKeys).not.toHaveBeenCalled();
    expect(s.$(".gs-desc")!.textContent).toBe("Ship It Dog");
    expect(s.stage.media().alt).toBe("Ship It Dog");
    expect(s.onChange).not.toHaveBeenCalled();
    expect(s.onDone).toHaveBeenCalledTimes(1);
  });

  it("an emptied description falls back to the pick's, then GIF", () => {
    const s = staged();
    const field = s.startEdit();
    field.value = "   ";
    key(field, "Enter");
    expect(s.stage.media().alt).toBe("Ship It Dog");
    const bare = staged({ pick: { ...pick, title: "", alt: "" } });
    const other = bare.startEdit();
    other.value = "";
    key(other, "Enter");
    expect(bare.stage.media().alt).toBe("GIF");
  });

  it("a pick restored with an edited description shows it, and an emptied one falls back to the title", () => {
    const s = staged({ pick: { ...pick, alt: "Edited before" } });
    expect(s.$(".gs-desc")!.textContent).toBe("Edited before");
    const field = s.startEdit();
    field.value = "";
    key(field, "Enter");
    expect(s.stage.media().alt).toBe("Ship It Dog");
  });

  it("caps the description so it fits the alt a chat message carries", () => {
    const field = staged().startEdit();
    // 340 UTF-16 units of at most 3 UTF-8 bytes each stay inside 1 KiB.
    expect(field.maxLength).toBe(340);
  });

  it("leaving the field keeps what was typed", () => {
    const s = staged();
    const field = s.startEdit();
    field.value = "Typed then clicked away";
    field.dispatchEvent(new FocusEvent("blur"));
    expect(s.stage.media().alt).toBe("Typed then clicked away");
    expect(s.field()).toBeNull();
  });

  it("Remove GIF in the menu, × or Backspace on the thumbnail unstages it", () => {
    const m = staged();
    m.more().click();
    m.items()[1]!.click();
    expect(m.onRemove).toHaveBeenCalledTimes(1);
    expect(m.box.querySelector(".gs")).toBeNull();
    const a = staged();
    a.$<HTMLButtonElement>(".gs-x")!.click();
    expect(a.onRemove).toHaveBeenCalledTimes(1);
    expect(a.box.querySelector(".gs")).toBeNull();
    const b = staged();
    const thumb = b.$(".gs-thumb")!;
    expect(thumb.tabIndex).toBe(0);
    key(thumb, "Backspace");
    expect(b.onRemove).toHaveBeenCalledTimes(1);
    expect(b.box.querySelector(".gs")).toBeNull();
    // Backspace in the description field edits the text.
    const c = staged();
    key(c.startEdit(), "Backspace");
    expect(c.onRemove).not.toHaveBeenCalled();
  });

  it("clear() after a send removes it without onRemove", () => {
    const s = staged();
    s.stage.clear();
    expect(s.box.querySelector(".gs")).toBeNull();
    expect(s.onRemove).not.toHaveBeenCalled();
  });

  it("names KLIPY's attribution for a KLIPY pick", () => {
    const s = staged({ pick: { ...pick, provider: "klipy" } });
    expect(s.$(".gs-attr")!.textContent).toBe("Powered by KLIPY");
  });
});

describe("kit.chat GIFs and Reduce Motion", () => {
  it("nothing in the picker or the stage moves: no animation or transition in the .cs-gif rules", () => {
    const rules = CHAT_CSS.split("}").filter((rule) => rule.includes(".cs-gif"));
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) expect(rule).not.toMatch(/animation|transition/);
  });

  it.each([
    ["on", true],
    ["off", false],
  ])(
    "with Reduce Motion %s, the stage shows the still, never the animated URL, and has no play button",
    (_name, reduce) => {
      const matchMedia = vi.fn((query: string) => ({
        matches: query.includes("prefers-reduced-motion") ? reduce : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      vi.stubGlobal("matchMedia", matchMedia);
      try {
        const box = document.createElement("div");
        document.body.append(box);
        const url = "https://media.giphy.com/media/a1/giphy.gif";
        const still = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
        const stage = chat().gifStage(box, {
          pick: { provider: "giphy", id: "a1", url, title: "T", alt: "T", previewData: still },
        });
        const thumb = stage.root.querySelector(".gs-thumb")!;
        expect([...thumb.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual([
          still,
        ]);
        expect(thumb.innerHTML).not.toContain("giphy.gif");
        // The buttons are ×, ⋯ and its menu: no play button, and nothing to start motion.
        expect(
          [...stage.root.querySelectorAll("button")].map(
            (b) => b.getAttribute("aria-label") ?? b.textContent,
          ),
        ).toEqual(["Remove GIF", "More for this GIF", "Edit description", "Remove GIF"]);
        thumb.dispatchEvent(new MouseEvent("mouseenter"));
        (thumb as HTMLElement).focus();
        expect(thumb.querySelector("img")!.getAttribute("src")).toBe(still);
        // Without a still, an empty tile.
        const bare = chat().gifStage(box, {
          pick: { provider: "giphy", id: "a2", url, title: "T", alt: "T" },
        });
        expect(bare.root.querySelector("img")).toBeNull();
        expect(bare.root.querySelector(".gs-thumb")!.innerHTML).not.toContain("giphy.gif");
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});

describe("kit.chat.gifPicker: next page on scroll", () => {
  const page = (ids: string[], next: number | null): Row => ({
    status: "ok",
    provider: "giphy",
    candidates: ids.map((id) => candidate(id)),
    next,
  });
  /** The results body as the browser would lay it out: 1000 px of grid in a 300 px window,
   *  scrolled `top` px. The end is within one row (84 px) from 616. */
  const scrollTo = (w: ReturnType<typeof world>, top: number) => {
    const body = w.$(".gp-body")!;
    Object.defineProperty(body, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(body, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(body, "scrollTop", { value: top, configurable: true });
    body.dispatchEvent(new Event("scroll"));
  };
  const cellIds = (w: ReturnType<typeof world>) =>
    [...w.picker.root.querySelectorAll<HTMLElement>("[role=option]")].map((c) => c.id);
  const searchesWithCursor = (w: ReturnType<typeof world>) =>
    w.calls("gifSearch").filter(([, args]) => args?.cursor !== undefined);
  const results = async (search: Row[]) => {
    const w = world({ search });
    w.picker.open();
    await settle();
    w.type("cat");
    await pause();
    return w;
  };

  it("fetches the next page once near the end, with the cursor, and appends it below", async () => {
    const w = await results([page(["a1", "a2"], 2), page(["a3", "a2", "a4"], 5)]);
    expect(w.calls("gifSearch")).toEqual([
      ["gifSearch", { query: "cat", limit: 10, provider: "giphy" }],
    ]);
    scrollTo(w, 100);
    expect(w.calls("gifSearch")).toHaveLength(1);
    let answer!: (value: Row) => void;
    w.act.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    scrollTo(w, 700);
    scrollTo(w, 710);
    expect(w.calls("gifSearch")).toHaveLength(2);
    expect(w.calls("gifSearch")[1]).toEqual([
      "gifSearch",
      { query: "cat", limit: 10, provider: "giphy", cursor: 2 },
    ]);
    answer(page(["a3", "a2", "a4"], 5));
    await settle();
    const cells = w.picker.root.querySelectorAll("[role=option]");
    expect(cells).toHaveLength(4);
    expect(w.picker.root.querySelectorAll("[role=listbox]")).toHaveLength(1);
    // Clicking an appended cell stages that GIF.
    cells[2].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(w.onStage.mock.calls[0][0].id).toBe("a3");
  });

  it("carries on from the cursor each page returns, then stops when none is returned", async () => {
    const w = await results([page(["a1"], 2), page(["a2"], 3), page(["a3"], null)]);
    scrollTo(w, 700);
    await settle();
    scrollTo(w, 700);
    await settle();
    expect(searchesWithCursor(w).map(([, args]) => args!.cursor)).toEqual([2, 3]);
    expect(cellIds(w)).toHaveLength(3);
    scrollTo(w, 700);
    await settle();
    expect(w.calls("gifSearch")).toHaveLength(3);
  });

  it("stops on an empty page, even when it names a cursor", async () => {
    const w = await results([page(["a1", "a2"], 2), page([], 3)]);
    scrollTo(w, 700);
    await settle();
    expect(w.calls("gifSearch")).toHaveLength(2);
    scrollTo(w, 700);
    await settle();
    expect(w.calls("gifSearch")).toHaveLength(2);
    expect(cellIds(w)).toHaveLength(2);
  });

  it("stops on a page of GIFs already shown", async () => {
    const w = await results([page(["a1", "a2"], 2), page(["a1", "a2"], 3)]);
    scrollTo(w, 700);
    await settle();
    scrollTo(w, 700);
    await settle();
    expect(w.calls("gifSearch")).toHaveLength(2);
    expect(cellIds(w)).toHaveLength(2);
  });

  it("asks for no next page when the first has no cursor", async () => {
    const w = await results([page(["a1", "a2"], null)]);
    scrollTo(w, 700);
    await settle();
    expect(w.calls("gifSearch")).toHaveLength(1);
  });

  it("keeps the results on a failed fetch, doesn't loop, and a later scroll retries", async () => {
    const w = await results([page(["a1", "a2"], 2), page(["a3"], null)]);
    w.act.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    scrollTo(w, 700);
    await settle();
    expect(cellIds(w)).toHaveLength(2);
    expect(w.calls("gifSearch")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(w.calls("gifSearch")).toHaveLength(2);
    w.act.mockImplementationOnce(async () => ({
      status: "error",
      error: "rateLimited",
      message: "slow down",
    }));
    scrollTo(w, 710);
    await settle();
    expect(cellIds(w)).toHaveLength(2);
    scrollTo(w, 720);
    await settle();
    expect(searchesWithCursor(w).map(([, args]) => args!.cursor)).toEqual([2, 2, 2]);
    expect(cellIds(w)).toHaveLength(3);
  });

  it("a new query starts again from the first page, and a late page for the old one is dropped", async () => {
    const w = await results([page(["a1", "a2"], 2)]);
    let late!: (value: Row) => void;
    w.act.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    scrollTo(w, 700);
    w.act.mockImplementationOnce(async () => page(["b1"], 2));
    w.type("dog");
    await pause();
    late(page(["a9"], 3));
    await settle();
    expect(w.calls("gifSearch").at(-1)).toEqual([
      "gifSearch",
      { query: "dog", limit: 10, provider: "giphy" },
    ]);
    expect(cellIds(w)).toHaveLength(1);
    scrollTo(w, 700);
    await settle();
    expect(w.calls("gifSearch").at(-1)).toEqual([
      "gifSearch",
      { query: "dog", limit: 10, provider: "giphy", cursor: 2 },
    ]);
  });

  it("closing drops a page that lands late", async () => {
    const w = await results([page(["a1", "a2"], 2)]);
    let late!: (value: Row) => void;
    w.act.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    scrollTo(w, 700);
    w.picker.close();
    late(page(["a3"], 3));
    await settle();
    expect(cellIds(w)).toHaveLength(2);
  });
});
