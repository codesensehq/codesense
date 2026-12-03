// SPDX-License-Identifier: MIT
/**
 * `kit.chat.emojiShortcodes` (/kit/v1/chat.js): the `:` shortcode list the app's composers and the Inbox pane share, on a
 * plain textarea. Typing opens it, its keys act only while it is open and never reach the page, and a pick replaces the
 * shortcode in the text.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubInsertText } from "@/test/insert-text-stub";
import { insertUndoable } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/dom.js";

const KIT = join(process.cwd(), "src-tauri/src/http/routes/dashboard_kit");
const CHAT_JS = readFileSync(join(KIT, "chat.js"), "utf8");
const RAW = JSON.parse(readFileSync(join(KIT, "emoji.json"), "utf8"));

type Row = Record<string, any>;
interface Shortcodes {
  root: HTMLElement;
  isOpen(): boolean;
  close(): void;
  destroy(): void;
}
const chat = () =>
  (
    window as unknown as {
      codesense: {
        kit: { chat: { emojiShortcodes(box: HTMLTextAreaElement, o: Row): Shortcodes } };
      };
    }
  ).codesense.kit.chat;

function setup(options: Row = {}, { focus = true } = {}) {
  const host = document.createElement("div");
  const box = document.createElement("textarea");
  host.append(box);
  document.body.append(host);
  if (focus) box.focus();
  const load = vi.fn(async () => RAW);
  const onInsert = vi.fn();
  // What the page hears: its own Enter-sends and Esc handlers, on an ancestor.
  const page = vi.fn();
  document.body.addEventListener("keydown", page);
  const list = chat().emojiShortcodes(box, { load, onInsert, host, ...options });
  const options_ = () => [...list.root.querySelectorAll<HTMLElement>('[role="option"]')];
  const selected = () => options_().find((o) => o.getAttribute("aria-selected") === "true");
  const status = () => host.querySelector<HTMLElement>('.sc-live[role="status"]')!;
  return { host, box, load, onInsert, page, list, options: options_, selected, status };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
async function type(box: HTMLTextAreaElement, value: string, caret = value.length) {
  box.value = value;
  box.setSelectionRange(caret, caret);
  box.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
}
const key = (target: Element, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  (window as unknown as { codesense: unknown }).codesense = { kit: {} };
  new Function(CHAT_JS)();
});
let insertText: ReturnType<typeof stubInsertText> | undefined;
afterEach(() => {
  insertText?.restore();
  insertText = undefined;
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelector("link[data-codesense-chat]")?.remove();
});

describe("kit.chat.emojiShortcodes", () => {
  it("opens a listbox of matches above the text, the first selected, with the textarea pointing at it", async () => {
    const s = setup();
    expect(s.box.getAttribute("aria-autocomplete")).toBe("list");
    expect(s.list.root.hidden).toBe(true);
    await type(s.box, "Merged and green :party");
    expect(s.list.isOpen()).toBe(true);
    expect(s.list.root.getAttribute("role")).toBe("listbox");
    expect(s.list.root.getAttribute("aria-label")).toBe("Emoji matching :party");
    expect(s.host.contains(s.list.root)).toBe(true);
    expect(s.options().map((o) => o.getAttribute("aria-label"))).toEqual([
      "party popper",
      "partying face",
    ]);
    expect(s.selected()).toBe(s.options()[0]);
    expect(s.box.getAttribute("aria-controls")).toBe(s.list.root.id);
    expect(s.box.getAttribute("aria-activedescendant")).toBe(s.options()[0]!.id);
    // The typed part of the name is bold; no keyword caused these.
    expect(s.options()[1]!.querySelector("b")!.textContent).toBe("party");
    expect(s.list.root.querySelector(".sc-kw")).toBeNull();
    expect(s.list.root.querySelector(".sc-foot")!.textContent).toContain("inserts");
    // A polite status line, outside the list, says it opened and how many it lists.
    expect(s.list.root.contains(s.status())).toBe(false);
    expect(s.status().textContent).toBe("2 emoji, up and down arrows to choose");
    expect(s.load).toHaveBeenCalledTimes(1);
    // Focus never leaves the textarea.
    expect(document.activeElement).toBe(s.box);
  });

  it("shows the keyword on the right when it caused the match, at most six rows", async () => {
    const s = setup();
    await type(s.box, ":celebrat");
    expect(s.options()).toHaveLength(6);
    expect(s.options()[0]!.querySelector(".sc-kw")!.textContent).toBe("celebration");
    // The keyword is in the option's name too, so a screen reader hears why it matched.
    expect(s.options()[0]!.getAttribute("aria-label")).toBe("raising hands, celebration");
    expect(s.status().textContent).toBe("6 emoji, up and down arrows to choose");
  });

  it("offers ❤️ first for :heart, a whole-word name before longer ones", async () => {
    const s = setup();
    await type(s.box, ":heart");
    expect(s.options()[0]!.getAttribute("aria-label")).toBe("red heart");
  });

  it("↑ and ↓ move the selection round the list, and no key reaches the page", async () => {
    const s = setup();
    await type(s.box, ":party");
    key(s.box, "ArrowDown");
    expect(s.selected()!.getAttribute("aria-label")).toBe("partying face");
    expect(s.box.getAttribute("aria-activedescendant")).toBe(s.selected()!.id);
    key(s.box, "ArrowDown");
    expect(s.selected()!.getAttribute("aria-label")).toBe("party popper");
    key(s.box, "ArrowUp");
    expect(s.selected()!.getAttribute("aria-label")).toBe("partying face");
    expect(s.page).not.toHaveBeenCalled();
  });

  it("Enter puts the emoji and a space in place of the shortcode, and closes", async () => {
    const s = setup();
    await type(s.box, "Merged and green :party");
    expect(key(s.box, "Enter")).toBe(false);
    expect(s.box.value).toBe("Merged and green 🎉 ");
    expect(s.box.selectionStart).toBe(s.box.value.length);
    expect(s.onInsert).toHaveBeenCalledWith("Merged and green 🎉 ", {
      e: "🎉",
      name: "party popper",
      toneable: 0,
    });
    expect(s.list.isOpen()).toBe(false);
    expect(s.list.root.hidden).toBe(true);
    expect(s.status().textContent).toBe("");
    expect(s.box.hasAttribute("aria-activedescendant")).toBe(false);
    expect(s.page).not.toHaveBeenCalled();
  });

  it("Tab inserts the selected one in the middle of the text, with no space before what follows", async () => {
    const s = setup();
    await type(s.box, "so :thumbs, then", 10);
    key(s.box, "ArrowDown");
    expect(key(s.box, "Tab")).toBe(false);
    expect(s.box.value).toBe("so 👎, then");
    expect(s.box.selectionStart).toBe(3 + "👎".length);
    expect(s.page).not.toHaveBeenCalled();
  });

  it("Esc closes it and stops there; Enter then reaches the page, and the shortcode stays closed as typing goes on", async () => {
    const s = setup();
    await type(s.box, ":party");
    expect(key(s.box, "Escape")).toBe(false);
    expect(s.list.isOpen()).toBe(false);
    expect(s.page).not.toHaveBeenCalled();
    expect(s.box.value).toBe(":party");
    key(s.box, "Enter");
    expect(s.page).toHaveBeenCalledTimes(1);
    expect(s.onInsert).not.toHaveBeenCalled();
    await type(s.box, ":partyi");
    expect(s.list.isOpen()).toBe(false);
    // A new shortcode opens it again.
    await type(s.box, ":partyi :celebr");
    expect(s.list.isOpen()).toBe(true);
  });

  it("leaves keys alone while closed, and Shift+Enter or a modified Enter while open", async () => {
    const s = setup();
    await type(s.box, "hello");
    key(s.box, "ArrowDown");
    key(s.box, "Enter");
    key(s.box, "Escape");
    expect(s.page).toHaveBeenCalledTimes(3);
    s.page.mockClear();
    await type(s.box, ":party");
    key(s.box, "Enter", { shiftKey: true });
    key(s.box, "Enter", { metaKey: true });
    expect(s.page).toHaveBeenCalledTimes(2);
    expect(s.onInsert).not.toHaveBeenCalled();
  });

  it.each([
    ["12:30", "a time"],
    ["http://x", "a URL"],
    [":a", "one letter"],
    ["a:bc", "after a word character"],
    [":zzqx", "no match"],
  ])("stays closed for %j (%s)", async (text) => {
    const s = setup();
    await type(s.box, text);
    expect(s.list.isOpen()).toBe(false);
    expect(s.box.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("waits for an IME to finish composing, and an IME's Enter never inserts", async () => {
    const s = setup();
    s.box.value = ":party";
    s.box.setSelectionRange(6, 6);
    s.box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    s.box.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    await settle();
    expect(s.list.isOpen()).toBe(false);
    s.box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await settle();
    expect(s.list.isOpen()).toBe(true);
    key(s.box, "Enter", { isComposing: true });
    key(s.box, "Enter", { keyCode: 229 });
    expect(s.onInsert).not.toHaveBeenCalled();
    expect(s.list.isOpen()).toBe(true);
  });

  it("closes when the caret leaves the shortcode, or the textarea loses focus", async () => {
    const s = setup();
    await type(s.box, ":party now");
    expect(s.list.isOpen()).toBe(false);
    await type(s.box, ":party now", 6);
    expect(s.list.isOpen()).toBe(true);
    s.box.setSelectionRange(10, 10);
    s.box.dispatchEvent(new KeyboardEvent("keyup", { key: "End", bubbles: true }));
    expect(s.list.isOpen()).toBe(false);
    await type(s.box, ":party");
    s.box.dispatchEvent(new FocusEvent("blur"));
    expect(s.list.isOpen()).toBe(false);
  });

  it("inserts a clicked row, keeping focus in the textarea", async () => {
    const s = setup();
    await type(s.box, ":party");
    const row = s.options()[1]!;
    for (const type of ["pointerdown", "mousedown"]) {
      const down = new Event(type, { bubbles: true, cancelable: true });
      row.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
    }
    row.click();
    expect(s.box.value).toBe("🥳 ");
    expect(document.activeElement).toBe(s.box);
  });

  it("draws and inserts in the page's skin tone", async () => {
    const s = setup({ tone: () => 3 });
    await type(s.box, ":thumbs");
    expect(s.options()[0]!.querySelector(".sc-em")!.textContent).toBe("👍🏽");
    key(s.box, "Enter");
    expect(s.box.value).toBe("👍🏽 ");
    expect(s.onInsert).toHaveBeenCalledWith("👍🏽 ", expect.objectContaining({ e: "👍" }));
  });

  it("does nothing in a read-only textarea", async () => {
    const s = setup();
    s.box.readOnly = true;
    await type(s.box, ":party");
    expect(s.list.isOpen()).toBe(false);
  });

  it("reads the data at a shortcode's colon, not before, so a quick :party then Enter inserts", async () => {
    const s = setup();
    await type(s.box, "hello");
    await type(s.box, "12:");
    expect(s.load).not.toHaveBeenCalled();
    await type(s.box, "hello :");
    expect(s.load).toHaveBeenCalledTimes(1);
    // The rest typed and entered with no wait between.
    s.box.value = "hello :party";
    s.box.setSelectionRange(12, 12);
    s.box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    key(s.box, "Enter");
    expect(s.box.value).toBe("hello 🎉 ");
    expect(s.page).not.toHaveBeenCalled();
    expect(s.load).toHaveBeenCalledTimes(1);
  });

  it("tries a failed read again once per new shortcode, not on every key", async () => {
    const load = vi.fn().mockRejectedValue(new Error("HTTP 500"));
    const s = setup({ load });
    await type(s.box, ":");
    await type(s.box, ":p");
    await type(s.box, ":pa");
    await type(s.box, ":par");
    s.box.dispatchEvent(new KeyboardEvent("keyup", { key: "r", bubbles: true }));
    await type(s.box, ":part");
    expect(load).toHaveBeenCalledTimes(1);
    load.mockResolvedValue(RAW);
    await type(s.box, ":part :");
    expect(load).toHaveBeenCalledTimes(2);
    await type(s.box, ":part :party");
    expect(s.list.isOpen()).toBe(true);
  });

  it("tries a failed read again at the same colon once a send cleared the box", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("HTTP 500")).mockResolvedValue(RAW);
    const s = setup({ load });
    await type(s.box, ":");
    await type(s.box, ":p");
    expect(load).toHaveBeenCalledTimes(1);
    // A send clears the box with no input event; the next message starts at index 0 too.
    s.box.value = "";
    await type(s.box, ":");
    expect(load).toHaveBeenCalledTimes(2);
    await type(s.box, ":party");
    expect(s.list.isOpen()).toBe(true);
  });

  it("lets Enter reach the page with the text as typed while the data is on its way", async () => {
    let resolve!: (raw: unknown) => void;
    const load = vi.fn(() => new Promise((r) => (resolve = r)));
    const s = setup({ load });
    await type(s.box, ":");
    await type(s.box, ":party");
    key(s.box, "Enter");
    expect(s.page).toHaveBeenCalledTimes(1);
    expect(s.box.value).toBe(":party");
    resolve(RAW);
    await settle();
  });

  it("draws nothing when destroyed while the data is on its way", async () => {
    let resolve!: (raw: unknown) => void;
    const load = vi.fn(() => new Promise((r) => (resolve = r)));
    const s = setup({ load });
    await type(s.box, ":party");
    s.list.destroy();
    resolve(RAW);
    await settle();
    expect(s.list.root.isConnected).toBe(false);
    expect(s.list.root.hidden).toBe(true);
    expect(s.box.hasAttribute("aria-controls")).toBe(false);
    expect(s.box.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("closes on a modified key, and the keyup after it opens it again while the shortcode is there", async () => {
    const s = setup();
    await type(s.box, ":party");
    key(s.box, "Enter", { metaKey: true });
    expect(s.list.isOpen()).toBe(false);
    expect(s.page).toHaveBeenCalledTimes(1);
    s.box.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    expect(s.list.isOpen()).toBe(true);
  });

  it("lets every key through, and inserts nothing, once the page changes the text under the list", async () => {
    const s = setup();
    await type(s.box, "draft :party");
    // A draft swap sets the value with no input event.
    s.box.value = "other draft";
    s.box.setSelectionRange(11, 11);
    expect(key(s.box, "Enter")).toBe(true);
    expect(s.page).toHaveBeenCalledTimes(1);
    expect(s.box.value).toBe("other draft");
    expect(s.list.isOpen()).toBe(false);
    expect(s.onInsert).not.toHaveBeenCalled();
  });

  it("opens on a keyup that moves the caret onto a shortcode, ↑ and ↓ included", async () => {
    const s = setup();
    await type(s.box, ":party\nnext", 11);
    expect(s.list.isOpen()).toBe(false);
    s.box.setSelectionRange(6, 6);
    s.box.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowUp", bubbles: true }));
    // Nothing typed a colon yet, so the data is read now and the list opens when it arrives.
    await settle();
    expect(s.list.isOpen()).toBe(true);
  });

  it("stays closed while text is selected", async () => {
    const s = setup();
    // The selection starts at the end of a shortcode, so only the selection keeps the list closed.
    s.box.value = "a :party x";
    s.box.setSelectionRange(8, 10);
    s.box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    expect(s.list.isOpen()).toBe(false);
  });

  it("does not read the data while the selection starts after a bare colon", async () => {
    const s = setup();
    s.box.value = "a :x";
    s.box.setSelectionRange(3, 4);
    s.box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    expect(s.load).not.toHaveBeenCalled();
  });

  it("goes in the textarea's parent when host is null", () => {
    const host = document.createElement("div");
    const box = document.createElement("textarea");
    host.append(box);
    document.body.append(host);
    const list = chat().emojiShortcodes(box, { load: async () => RAW, host: null });
    expect(list.root.parentElement).toBe(host);
  });

  it("leaves no listener, list or attribute behind after destroy", async () => {
    const s = setup();
    await type(s.box, ":party");
    s.list.destroy();
    expect(s.host.contains(s.list.root)).toBe(false);
    expect(s.box.hasAttribute("aria-autocomplete")).toBe(false);
    expect(s.box.hasAttribute("aria-controls")).toBe(false);
    expect(s.box.hasAttribute("aria-activedescendant")).toBe(false);
    await type(s.box, ":celebr");
    key(s.box, "Enter");
    expect(s.page).toHaveBeenCalledTimes(1);
    expect(s.onInsert).not.toHaveBeenCalled();
  });
});

describe("an insert through the browser's undo stack", () => {
  it("is one insertText over the shortcode, with the glyph and a space at the end of the text", async () => {
    insertText = stubInsertText();
    const s = setup();
    await type(s.box, "Merged and green :party");
    insertText.inputs.count = 0; // the typing\'s own
    key(s.box, "Enter");
    expect(insertText.exec).toHaveBeenCalledTimes(1);
    expect(insertText.calls).toEqual([
      { args: ["insertText", false, "🎉 "], focused: true, start: 17, end: 23 },
    ]);
    expect(s.box.value).toBe("Merged and green 🎉 ");
    expect(s.box.selectionStart).toBe(s.box.value.length);
    expect(insertText.inputs.count).toBe(1);
    expect(insertText.writes).not.toHaveBeenCalled();
    expect(s.onInsert).toHaveBeenCalledTimes(1);
    expect(s.onInsert).toHaveBeenCalledWith("Merged and green 🎉 ", {
      e: "🎉",
      name: "party popper",
      toneable: 0,
    });
    await settle();
    expect(s.list.isOpen()).toBe(false);
  });

  it("is the glyph alone before more text", async () => {
    insertText = stubInsertText();
    const s = setup();
    await type(s.box, "so :thumbs, then", 10);
    insertText.inputs.count = 0; // the typing\'s own
    key(s.box, "Tab");
    expect(insertText.calls.map((c) => c.args)).toEqual([["insertText", false, "👍"]]);
    expect(s.box.value).toBe("so 👍, then");
    expect(insertText.inputs.count).toBe(1);
    expect(s.onInsert).toHaveBeenCalledTimes(1);
  });

  it("a click on a row is the same single insert, and the list stays shut after it", async () => {
    insertText = stubInsertText();
    const s = setup();
    await type(s.box, "hi :smi");
    insertText.inputs.count = 0; // the typing\'s own
    s.options()[0]!.click();
    await settle();
    expect(insertText.exec).toHaveBeenCalledTimes(1);
    expect(s.box.value.startsWith("hi ")).toBe(true);
    expect(insertText.inputs.count).toBe(1);
    expect(s.list.isOpen()).toBe(false);
    expect(s.onInsert).toHaveBeenCalledTimes(1);
  });

  it.each(["refuses", "throws", "absent"] as const)(
    "writes the value once, with no input event, when execCommand %s",
    async (mode) => {
      insertText = stubInsertText(mode);
      const s = setup();
      await type(s.box, "Merged and green :party");
      insertText.inputs.count = 0; // the typing\'s own
      key(s.box, "Enter");
      expect(s.box.value).toBe("Merged and green 🎉 ");
      expect(s.box.selectionStart).toBe(s.box.value.length);
      expect(insertText.writes).toHaveBeenCalledTimes(1);
      expect(insertText.inputs.count).toBe(0);
      expect(insertText.exec).toHaveBeenCalledTimes(mode === "absent" ? 0 : 1);
      expect(s.onInsert).toHaveBeenCalledTimes(1);
    },
  );
});

describe("insertUndoable", () => {
  function box(value: string) {
    const el = document.createElement("textarea");
    document.body.append(el);
    el.value = value;
    return el;
  }

  it("focuses the box, selects the range and inserts once", () => {
    insertText = stubInsertText();
    const el = box("hi there");
    insertUndoable(el, 3, 8, "🚀");
    expect(document.activeElement).toBe(el);
    expect(insertText.calls).toEqual([
      { args: ["insertText", false, "🚀"], focused: true, start: 3, end: 8 },
    ]);
    expect(el.value).toBe("hi 🚀");
    expect(el.selectionStart).toBe(3 + "🚀".length);
    expect(insertText.inputs.count).toBe(1);
  });

  it("writes the value for a read-only box without asking the browser, as before", () => {
    insertText = stubInsertText();
    const el = box("hi there");
    el.readOnly = true;
    insertUndoable(el, 3, 8, "🚀");
    expect(insertText.exec).not.toHaveBeenCalled();
    expect(insertText.writes).toHaveBeenCalledTimes(1);
    expect(el.value).toBe("hi 🚀");
    expect(el.selectionStart).toBe(3 + "🚀".length);
  });

  it.each(["refuses", "throws", "absent"] as const)("writes the value once when it %s", (mode) => {
    insertText = stubInsertText(mode);
    const el = box("hi there");
    insertUndoable(el, 3, 8, "🚀");
    expect(el.value).toBe("hi 🚀");
    expect(insertText.writes).toHaveBeenCalledTimes(1);
    expect(insertText.inputs.count).toBe(0);
  });
});
