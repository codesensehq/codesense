// SPDX-License-Identifier: MIT
/**
 * `kit.chat.emojiPicker` (/kit/v1/chat.js): the picker the Inbox pane's reactions and the app's composers share, driven
 * through its options only: Recent, the skin tone, what Enter does and what a pick does come from the page.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KIT = join(process.cwd(), "src-tauri/src/http/routes/dashboard_kit");
const CHAT_JS = readFileSync(join(KIT, "chat.js"), "utf8");
const RAW = JSON.parse(readFileSync(join(KIT, "emoji.json"), "utf8"));

type Row = Record<string, any>;
interface Picker {
  root: HTMLElement;
  open(): void;
  close(reason?: string): void;
  toggle(): void;
  isOpen(): boolean;
  cols(): number;
  setColumns(cols: number): void;
  refresh(): void;
  destroy(): void;
}
const chat = () =>
  (
    window as unknown as {
      codesense: {
        kit: {
          chat: {
            emojiPicker(el: Element, o: Row): Picker;
            emojiColumns(width: number, o?: { max?: number; chrome?: number }): number;
          };
        };
      };
    }
  ).codesense.kit.chat;

function setup(options: Row = {}) {
  const el = document.createElement("div");
  const anchor = document.createElement("button");
  const outside = document.createElement("p");
  el.append(anchor);
  document.body.append(el, outside);
  const load = vi.fn(async () => RAW);
  const onPick = vi.fn();
  const onTone = vi.fn();
  const onClose = vi.fn();
  const parentKeys = vi.fn();
  el.addEventListener("keydown", parentKeys);
  const picker = chat().emojiPicker(el, {
    load,
    onPick,
    onTone,
    onClose,
    anchor,
    recents: () => [
      { e: "👍", name: "thumbs up", toneable: 1 },
      { e: "🎉", name: "party popper" },
    ],
    ...options,
  });
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
    picker.root.querySelector<T>(selector);
  const search = () => $<HTMLInputElement>('input[type="search"]')!;
  const cells = (group: string) => [
    ...picker.root.querySelectorAll<HTMLButtonElement>(
      `[role="rowgroup"][aria-label="${group}"] [role="gridcell"]`,
    ),
  ];
  return {
    el,
    anchor,
    outside,
    load,
    onPick,
    onTone,
    onClose,
    parentKeys,
    picker,
    $,
    search,
    cells,
  };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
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

describe("kit.chat.emojiPicker", () => {
  it("opens as the All emoji dialog with focus in search, Recent from the page and the data read once", async () => {
    const s = setup();
    expect(s.picker.root.hidden).toBe(true);
    expect(s.picker.root.getAttribute("role")).toBe("dialog");
    expect(s.picker.root.getAttribute("aria-label")).toBe("All emoji");
    s.picker.open();
    expect(s.picker.root.hidden).toBe(false);
    expect(document.activeElement).toBe(s.search());
    expect(s.anchor.getAttribute("aria-expanded")).toBe("true");
    await settle();
    expect(s.cells("Recent").map((c) => c.textContent)).toEqual(["👍", "🎉"]);
    expect(
      s.picker.root.querySelector('[role="rowgroup"][aria-label="Smileys & emotion"]'),
    ).not.toBeNull();
    expect(s.picker.root.querySelectorAll('[role="tab"]').length).toBe(1 + RAW.groups.length);
    s.picker.close();
    s.picker.open();
    await settle();
    expect(s.load).toHaveBeenCalledTimes(1);
  });

  it("picks a cell: it closes first, then hands the page the glyph and its item", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    s.cells("Recent")[1]!.click();
    expect(s.picker.isOpen()).toBe(false);
    expect(s.picker.root.hidden).toBe(true);
    expect(s.onClose).toHaveBeenCalledWith("pick");
    expect(s.onPick).toHaveBeenCalledWith("🎉", { e: "🎉", name: "party popper", toneable: 0 });
    expect(s.anchor.getAttribute("aria-expanded")).toBe("false");
  });

  it("draws the page's skin tone and reports a new one", async () => {
    let tone = 3;
    const s = setup({ tone: () => tone, onTone: (t: number) => (tone = t) });
    s.picker.open();
    await settle();
    expect(s.cells("Recent")[0]!.textContent).toBe("👍🏽");
    const toneButton = s.$(".ep-tone")!;
    expect(toneButton.getAttribute("aria-label")).toBe("Skin tone: Medium");
    toneButton.click();
    const dark = s.$<HTMLButtonElement>('[role="radiogroup"] [aria-label="Dark"]')!;
    dark.click();
    expect(tone).toBe(5);
    expect(s.cells("Recent")[0]!.textContent).toBe("👍🏿");
    expect(toneButton.getAttribute("aria-label")).toBe("Skin tone: Dark");
  });

  it("searches, and Enter in search picks the first result", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    s.search().value = "thumbs";
    s.search().dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    expect(s.cells("Results")[0]!.getAttribute("aria-label")).toBe("thumbs up");
    key(s.search(), "Enter");
    expect(s.onPick).toHaveBeenCalledWith("👍", expect.objectContaining({ name: "thumbs up" }));
    expect(s.parentKeys).not.toHaveBeenCalled();
  });

  it("says when a search finds nothing", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    s.search().value = "zzzz";
    s.search().dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    expect(s.picker.root.textContent).toContain('No emoji for "zzzz"');
  });

  it("offers Retry after a failed read, and reads again", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("HTTP 500")).mockResolvedValue(RAW);
    const s = setup({ load });
    s.picker.open();
    await settle();
    expect(s.picker.root.textContent).toContain("Couldn't load emoji.");
    const retry = [...s.picker.root.querySelectorAll("button")].find(
      (b) => b.textContent === "Retry",
    )!;
    retry.click();
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(s.cells("Recent").length).toBe(2);
  });

  it("moves through the grid with arrows, and Enter picks", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    key(s.search(), "ArrowDown");
    expect(document.activeElement).toBe(s.cells("Recent")[0]);
    key(document.activeElement!, "ArrowRight");
    expect(document.activeElement).toBe(s.cells("Recent")[1]);
    key(document.activeElement!, "Enter");
    expect(s.onPick).toHaveBeenCalledWith("🎉", expect.anything());
  });

  it("takes the foot's key word and pressed states from the page", async () => {
    const s = setup({
      hint: (glyph: string | null) =>
        glyph === "🎉"
          ? { key: "removes", note: "You reacted with this", pressed: true }
          : { key: "reacts", pressed: false },
    });
    s.picker.open();
    await settle();
    expect(s.$(".ep-foot")!.textContent).toContain("reacts");
    const [thumbs, party] = s.cells("Recent");
    expect(thumbs!.getAttribute("aria-pressed")).toBe("false");
    expect(party!.getAttribute("aria-pressed")).toBe("true");
    party!.dispatchEvent(new Event("focusin", { bubbles: true }));
    expect(s.$(".ep-foot")!.textContent).toContain("You reacted with this");
    expect(s.$(".ep-foot")!.textContent).toContain("removes");
  });

  it("says Enter inserts when the page gives no hint, and has no pressed state", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    expect(s.$(".ep-foot")!.textContent).toContain("inserts");
    expect(s.cells("Recent")[0]!.hasAttribute("aria-pressed")).toBe(false);
  });

  it("closes on Esc without the key reaching the page", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    key(s.search(), "Escape");
    expect(s.onClose).toHaveBeenCalledWith("escape");
    expect(s.parentKeys).not.toHaveBeenCalled();
  });

  it("closes on a press outside, but not on its anchor", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    s.anchor.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(s.picker.isOpen()).toBe(true);
    s.outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(s.onClose).toHaveBeenCalledWith("outside");
  });

  it("passes a close reason on, and sets its columns", async () => {
    const s = setup();
    s.picker.setColumns(5);
    expect(s.picker.cols()).toBe(5);
    expect(s.picker.root.style.getPropertyValue("--ep-cols")).toBe("5");
    s.picker.open();
    await settle();
    expect(s.cells("Recent")[0]!.parentElement!.children.length).toBe(2);
    s.picker.close("quiet");
    expect(s.onClose).toHaveBeenCalledWith("quiet");
  });

  it("with no recents, draws no empty Recent and reaches the grid both ways from search", async () => {
    const s = setup({ recents: () => [] });
    s.picker.open();
    await settle();
    expect(s.picker.root.querySelector('[role="rowgroup"][aria-label="Recent"]')).toBeNull();
    expect(s.$<HTMLButtonElement>('[role="tab"][data-key="recent"]')!.hidden).toBe(true);
    const first = s.cells("Smileys & emotion")[0]!;
    expect(first.tabIndex).toBe(0);
    key(s.search(), "ArrowDown");
    expect(document.activeElement).toBe(first);
    key(first, "ArrowUp");
    expect(document.activeElement).toBe(s.search());
    s.search().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(first);
    key(first, "Tab");
    expect(document.activeElement).toBe(s.search());
  });

  it("ArrowDown straight after typing moves into the new results", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    s.search().value = "thumbs";
    s.search().dispatchEvent(new Event("input"));
    key(s.search(), "ArrowDown");
    expect(document.activeElement).toBe(s.cells("Results")[0]);
    await vi.advanceTimersByTimeAsync(100);
    expect(document.activeElement).toBe(s.cells("Results")[0]);
  });

  it("shows the loading state, not the error, when it reopens after a failed read", async () => {
    let fail: (e: Error) => void = () => {};
    const load = vi
      .fn()
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockImplementation(() => new Promise(() => {}));
    const s = setup({ load });
    s.picker.open();
    fail(new Error("HTTP 500"));
    await settle();
    expect(s.picker.root.textContent).toContain("Couldn't load emoji.");
    s.picker.close();
    s.picker.open();
    expect(s.picker.root.textContent).not.toContain("Couldn't load emoji.");
    expect(s.$(".ep-sk")).not.toBeNull();
  });

  it("keeps its columns in range, and keeps focus when they change while open", async () => {
    const s = setup();
    s.picker.setColumns(Infinity);
    expect(s.picker.cols()).toBe(8);
    s.picker.setColumns(Number.NaN);
    expect(s.picker.cols()).toBe(8);
    s.picker.setColumns(100);
    expect(s.picker.cols()).toBe(16);
    s.picker.setColumns(-3);
    expect(s.picker.cols()).toBe(1);
    s.picker.setColumns(8);
    s.picker.open();
    await settle();
    key(s.search(), "ArrowDown");
    key(document.activeElement!, "ArrowRight");
    s.picker.setColumns(4);
    expect(document.activeElement).toBe(s.cells("Recent")[1]);
    expect(s.picker.root.style.getPropertyValue("--ep-cols")).toBe("4");
  });

  it("moves by row ends and sections with Home, End and the page keys", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    key(s.search(), "ArrowDown");
    key(document.activeElement!, "End");
    expect(document.activeElement).toBe(s.cells("Recent")[1]);
    key(document.activeElement!, "Home");
    expect(document.activeElement).toBe(s.cells("Recent")[0]);
    key(document.activeElement!, "PageDown");
    expect(document.activeElement).toBe(s.cells("Smileys & emotion")[0]);
    key(document.activeElement!, "PageUp");
    expect(document.activeElement).toBe(s.cells("Recent")[0]);
  });

  it("sends a typed letter in the grid to search", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    key(s.search(), "ArrowDown");
    key(document.activeElement!, "h");
    expect(document.activeElement).toBe(s.search());
    expect(s.search().value).toBe("h");
  });

  it("leaves no listener behind after destroy", async () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const s = setup();
    s.picker.open();
    await settle();
    s.picker.destroy();
    expect(s.el.contains(s.picker.root)).toBe(false);
    const added = add.mock.calls.map(([type, fn]) => [type, fn]);
    const removed = remove.mock.calls.map(([type, fn]) => [type, fn]);
    expect(added.length).toBeGreaterThan(0);
    expect(removed).toEqual(expect.arrayContaining(added));
    s.onClose.mockClear();
    s.outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(s.onClose).not.toHaveBeenCalled();
  });

  it("with Recent hidden, the tab arrows skip it and wrap between the visible tabs", async () => {
    const s = setup({ recents: () => [] });
    s.picker.open();
    await settle();
    const visible = [
      ...s.picker.root.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([hidden])'),
    ];
    expect(visible[0]!.dataset.key).not.toBe("recent");
    visible[0]!.focus();
    key(visible[0]!, "ArrowLeft");
    expect(document.activeElement).toBe(visible.at(-1));
    key(visible.at(-1)!, "ArrowRight");
    expect(document.activeElement).toBe(visible[0]);
    const stops = [...s.picker.root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].filter(
      (tab) => tab.tabIndex === 0,
    );
    expect(stops).toEqual([visible[0]]);
  });

  it("moves round the skin tone radios with the arrows, one Tab stop", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    s.$(".ep-tone")!.click();
    const radios = [...s.picker.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(document.activeElement).toBe(radios[0]);
    key(radios[0]!, "ArrowLeft");
    expect(document.activeElement).toBe(radios.at(-1));
    key(radios.at(-1)!, "ArrowRight");
    expect(document.activeElement).toBe(radios[0]);
    key(radios[0]!, "ArrowRight");
    expect(document.activeElement).toBe(radios[1]);
    expect(radios.filter((radio) => radio.tabIndex === 0)).toEqual([radios[1]]);
    expect(s.onTone).not.toHaveBeenCalled();
    expect(s.parentKeys).not.toHaveBeenCalled();
  });

  it("ignores keys while an IME is composing: no pick, no move", async () => {
    const s = setup();
    s.picker.open();
    await settle();
    const composing = (target: Element, name: string, init: KeyboardEventInit) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }),
      );
    s.search().value = "party";
    composing(s.search(), "Enter", { isComposing: true });
    expect(s.onPick).not.toHaveBeenCalled();
    expect(s.picker.isOpen()).toBe(true);
    s.search().value = "";
    key(s.search(), "ArrowDown");
    const [first, second] = s.cells("Recent");
    composing(first!, "Enter", { keyCode: 229 });
    composing(first!, "ArrowRight", { isComposing: true });
    expect(s.onPick).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
    key(first!, "ArrowRight");
    expect(document.activeElement).toBe(second);
  });

  it("refresh() redraws the tone button and pressed states in place, and does nothing closed", async () => {
    let tone = 0;
    let mine = new Set<string>();
    const hint = vi.fn((glyph: string | null) =>
      glyph === null ? null : { pressed: mine.has(glyph) },
    );
    const s = setup({ tone: () => tone, hint });
    s.picker.refresh();
    expect(hint).not.toHaveBeenCalled();
    s.picker.open();
    await settle();
    const party = s.cells("Recent")[1]!;
    expect(party.getAttribute("aria-pressed")).toBe("false");
    mine = new Set(["🎉"]);
    tone = 2;
    s.picker.refresh();
    expect(s.cells("Recent")[1]).toBe(party);
    expect(party.getAttribute("aria-pressed")).toBe("true");
    expect(s.$(".ep-tone")!.getAttribute("aria-label")).toBe("Skin tone: Medium-light");
  });

  it("emojiColumns fits 36px cells in a width, between 1 and the cap", () => {
    const { emojiColumns } = chat();
    expect(emojiColumns(540)).toBe(13);
    expect(emojiColumns(540, { chrome: 0 })).toBe(15);
    expect(emojiColumns(540, { max: 8 })).toBe(8);
    expect(emojiColumns(2000)).toBe(16);
    expect(emojiColumns(20)).toBe(1);
    expect(emojiColumns(Number.NaN)).toBe(1);
  });
});
