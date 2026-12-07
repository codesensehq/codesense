// SPDX-License-Identifier: MIT
/**
 * `chat/emoji-support.js`: which emoji the system font can draw. A glyph drawn as the missing-glyph box, or as a sequence fallen into
 * its parts, is skipped; a page that cannot measure keeps them all. `loadEmoji` leaves the refused ones out of every section.
 */
import { describe, expect, it } from "vitest";

import { loadEmoji } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-core.js";
import { drawableEmoji } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-support.js";

const ONE = 32;
const BOX = 20;
const MISSING = "\u{10FFFE}";
const NEW = "\u{1FAEA}";
const SPLIT = "⛓️‍\u{1F4A5}";

/** A document whose canvas measures like a system font: one emoji is 32 wide, a missing glyph 20, a split sequence two emoji. */
function docMeasuring(widths: Record<string, number>, ctx: object | null = {}): Document {
  const context = {
    font: "",
    measureText: (text: string) => ({ width: widths[text] ?? ONE }),
    ...ctx,
  };
  return {
    createElement: () => ({ getContext: () => (ctx === null ? null : context) }),
  } as unknown as Document;
}

describe("drawableEmoji", () => {
  const doc = docMeasuring({ "😀": ONE, [MISSING]: BOX, [NEW]: BOX, [SPLIT]: ONE * 2 });

  it("keeps an emoji drawn as one glyph", () => {
    expect(drawableEmoji(doc)("🎉")).toBe(true);
  });

  it("skips an emoji drawn as the missing-glyph box", () => {
    expect(drawableEmoji(doc)(NEW)).toBe(false);
  });

  it("skips a sequence the font draws as its parts", () => {
    expect(drawableEmoji(doc)(SPLIT)).toBe(false);
  });

  it("keeps everything where it cannot measure", () => {
    expect(drawableEmoji(docMeasuring({}, null))(NEW)).toBe(true);
  });

  it("keeps everything where no font draws emoji, so the picker is not emptied", () => {
    const bare = docMeasuring({ "😀": BOX, [MISSING]: BOX, [NEW]: BOX });
    expect(drawableEmoji(bare)(NEW)).toBe(true);
  });
});

describe("loadEmoji with a keep test", () => {
  const raw = {
    groups: [{ key: "smileys-emotion", label: "smileys" }],
    e: [
      [0, "😀", "grinning face", ""],
      [0, NEW, "distorted face", ""],
    ],
  };

  it("leaves a refused emoji out of the list and its section", async () => {
    const data = await loadEmoji(
      async () => raw,
      drawableEmoji(docMeasuring({ [NEW]: BOX, [MISSING]: BOX })),
    );
    expect(data.list.map((x) => x.e)).toEqual(["😀"]);
    expect(data.groups[0]!.items.map((x) => x.e)).toEqual(["😀"]);
  });

  it("keeps all of them without one", async () => {
    expect((await loadEmoji(async () => raw)).list).toHaveLength(2);
  });
});
