// SPDX-License-Identifier: MIT
/**
 * The chat's thread stays at its newest message while the person types in a multi-line
 * composer: the seam between the composer's box growing with its text (`growMessageBox`) and the
 * thread pinned to its end (`useStickToBottom`). Happy DOM lays nothing out, so the column is
 * laid out here as a browser does: the thread takes what the composer leaves, and a layout (any
 * read of a size) clamps the thread's scroll to its new end, the scroll event following a frame
 * later.
 */
import { act, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useStickToBottom } from "../hooks/use-stick-to-bottom";
import { growMessageBox } from "./composer";

/** The column's height, the thread's content, one line of the box, and the box's text. */
const COLUMN = 600;
const CONTENT = 2000;
const ONE_LINE = 24;
const MULTI_LINE = 160;

function Chat() {
  const thread = useRef<HTMLDivElement>(null);
  useStickToBottom(thread, "conversation", "messages");
  return (
    <div>
      <div ref={thread} data-testid="thread" />
      <div data-testid="row">
        <textarea
          aria-label="Message"
          defaultValue={"one\ntwo\nthree\nfour\nfive\nsix"}
          onChange={(e) => growMessageBox(e.currentTarget)}
        />
      </div>
    </div>
  );
}

/** Lays the column out as a browser does, from the box's and its row's styles. */
function layOut(thread: HTMLElement, row: HTMLElement, box: HTMLTextAreaElement) {
  let top = 0;
  const boxHeight = () => {
    const h = box.style.height;
    return h === "" || h === "auto" ? ONE_LINE : parseFloat(h);
  };
  const rowHeight = () => Math.max(parseFloat(row.style.minHeight) || 0, boxHeight());
  const clientHeight = () => COLUMN - rowHeight();
  // A layout: the thread's scroll can be no further than its new end. A change fires a scroll
  // event a frame later, when the column is laid out as it ends up.
  const flush = () => {
    const end = CONTENT - clientHeight();
    if (top > end) {
      top = end;
      setTimeout(() => thread.dispatchEvent(new Event("scroll")), 0);
    }
  };
  Object.defineProperties(thread, {
    scrollHeight: { get: () => CONTENT, configurable: true },
    clientHeight: { get: () => (flush(), clientHeight()), configurable: true },
    scrollTop: {
      get: () => (flush(), top),
      set: (v: number) => {
        top = Math.max(0, Math.min(v, CONTENT - clientHeight()));
      },
      configurable: true,
    },
  });
  Object.defineProperty(row, "offsetHeight", {
    get: () => (flush(), rowHeight()),
    configurable: true,
  });
  Object.defineProperty(box, "scrollHeight", {
    get: () => (flush(), MULTI_LINE),
    configurable: true,
  });
}

const frame = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const atEnd = (el: HTMLElement) => el.scrollTop === el.scrollHeight - el.clientHeight;

afterEach(() => {
  document.body.replaceChildren();
});

describe("typing in a multi-line composer", () => {
  it.each([
    ["a space", (box: HTMLTextAreaElement) => `${box.value} `],
    ["a Backspace", (box: HTMLTextAreaElement) => box.value.slice(0, -1)],
  ])("keeps the thread at its newest message after %s", async (_key, edit) => {
    const { getByTestId, getByLabelText } = render(<Chat />);
    const thread = getByTestId("thread");
    const box = getByLabelText("Message") as HTMLTextAreaElement;
    layOut(thread, getByTestId("row"), box);
    // The box has grown to its six lines, and the thread is at its end.
    growMessageBox(box);
    thread.scrollTop = CONTENT;
    thread.dispatchEvent(new Event("scroll"));
    await frame();
    expect(atEnd(thread)).toBe(true);

    for (let i = 0; i < 3; i++) {
      fireEvent.change(box, { target: { value: edit(box) } });
      await frame();
      expect(atEnd(thread), `after key ${i + 1}`).toBe(true);
    }
  });
});
