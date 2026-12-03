// SPDX-License-Identifier: MIT
import { vi } from "vitest";

export type InsertTextMode = "ok" | "refuses" | "throws" | "absent";

/**
 * `document.execCommand("insertText")` as a browser runs it: the text goes over the focused
 * textarea's selection and one bubbling `input` event follows. happy-dom has no `execCommand`, so
 * this is the only way a test reaches that path. `refuses` returns false (a hidden or inert box),
 * `throws` throws, and `absent` leaves it undefined. `calls` records what the box looked like at
 * each call; `writes` counts the `setRangeText` writes that are not the stub's own, i.e. the
 * fallback. Call `restore()` in `afterEach`.
 */
export function stubInsertText(mode: InsertTextMode = "ok") {
  const calls: { args: unknown[]; focused: boolean; start: number; end: number }[] = [];
  const inputs = { count: 0 };
  // The textarea's only: a picker's own search box fires `input` too.
  const onInput = (event: Event) => {
    if (event.target instanceof HTMLTextAreaElement) inputs.count += 1;
  };
  document.addEventListener("input", onInput, true);
  const original = HTMLTextAreaElement.prototype.setRangeText;
  const writes = vi.spyOn(HTMLTextAreaElement.prototype, "setRangeText");
  const exec = vi.fn((command: string, ui: boolean, text: string) => {
    const box = document.activeElement as HTMLTextAreaElement;
    calls.push({
      args: [command, ui, text],
      focused: box instanceof HTMLTextAreaElement,
      start: box.selectionStart,
      end: box.selectionEnd,
    });
    if (mode === "throws") throw new Error("not allowed");
    if (mode === "refuses") return false;
    const { selectionStart: start, selectionEnd: end } = box;
    original.call(box, text, start, end);
    box.setSelectionRange(start + text.length, start + text.length);
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    return true;
  });
  if (mode !== "absent") (document as unknown as { execCommand: unknown }).execCommand = exec;
  return {
    exec,
    calls,
    inputs,
    writes,
    restore() {
      document.removeEventListener("input", onInput, true);
      delete (document as unknown as { execCommand?: unknown }).execCommand;
      writes.mockRestore();
    },
  };
}
