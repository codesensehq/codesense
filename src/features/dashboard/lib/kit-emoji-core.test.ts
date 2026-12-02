// SPDX-License-Identifier: MIT
/**
 * `chat/emoji-core.js`, the pure emoji helpers the kit's picker and the app's composers and rows share: which text is a
 * lone emoji (with and without `Intl.Segmenter`), inserting at the caret, and reading and searching the kit's emoji data.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  insertAt,
  isLoneEmoji,
  loadEmoji,
  searchEmoji,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-core.js";

const KIT = join(process.cwd(), "src-tauri/src/http/routes/dashboard_kit");
const RAW = JSON.parse(readFileSync(join(KIT, "emoji.json"), "utf8"));

const LONE: [string, string][] = [
  ["😀", "one emoji"],
  ["👍🏽", "a skin tone"],
  ["❤️", "VS16"],
  ["👨‍👩‍👧", "a ZWJ family"],
  ["🏳️‍🌈", "a ZWJ flag with VS16"],
  ["🧑🏽‍🤝‍🧑🏽", "a toned ZWJ sequence"],
  ["🇳🇴", "a flag"],
  ["🏴󠁧󠁢󠁳󠁣󠁴󠁿", "a tag flag"],
  ["1️⃣", "a keycap"],
  ["😀 😀 😀", "three with spaces"],
  ["😀😀", "two together"],
  ["  🎉\n", "whitespace around"],
];
const NOT_LONE: [string, string][] = [
  ["", "empty"],
  ["   ", "only whitespace"],
  ["1", "a digit"],
  ["#", "a hash"],
  ["©", "a text-style symbol"],
  ["hi 😀", "words before"],
  ["a😀", "a letter touching"],
  ["😀😀😀😀", "four"],
  ["🏽", "a bare skin-tone modifier"],
  ["🇳", "half a flag"],
  ["🇳🇴🇳", "a flag and a half"],
  ["😀.", "punctuation"],
];

function table() {
  it.each(LONE)("%s is lone (%s)", (text) => expect(isLoneEmoji(text)).toBe(true));
  it.each(NOT_LONE)("%j is not lone (%s)", (text) => expect(isLoneEmoji(text)).toBe(false));
}

describe("isLoneEmoji", () => {
  table();
  it("is false for anything that isn't a string", () => {
    expect(isLoneEmoji(null as unknown as string)).toBe(false);
    expect(isLoneEmoji(undefined as unknown as string)).toBe(false);
  });
});

describe("isLoneEmoji without Intl.Segmenter (the regex fallback)", () => {
  const Segmenter = Intl.Segmenter;
  afterEach(() => {
    (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter = Segmenter;
  });
  // Each case removes it, so a cached segmenter would show up as a pass for the wrong reason.
  const without = () => {
    delete (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  };
  it.each(LONE)("%s is lone (%s)", (text) => {
    without();
    expect(isLoneEmoji(text)).toBe(true);
  });
  it.each(NOT_LONE)("%j is not lone (%s)", (text) => {
    without();
    expect(isLoneEmoji(text)).toBe(false);
  });
});

describe("insertAt", () => {
  it("inserts at the caret and keeps the rest", () => {
    expect(insertAt("ab", 1, 1, "😀")).toEqual({ value: "a😀b", caret: 1 + "😀".length });
  });
  it("replaces a selection", () => {
    expect(insertAt("hello world", 6, 11, "🌍")).toEqual({ value: "hello 🌍", caret: 6 + 2 });
  });
  it("clamps a caret outside the value and orders a reversed range", () => {
    expect(insertAt("ab", 9, 9, "!")).toEqual({ value: "ab!", caret: 3 });
    expect(insertAt("abcd", 3, 1, "-")).toEqual({ value: "a-d", caret: 2 });
  });
});

describe("loadEmoji and searchEmoji", () => {
  it("reads the kit's data into groups with labels and the tone flag", async () => {
    const data = await loadEmoji(async () => RAW);
    expect(data.groups[0]).toMatchObject({ key: "smileys-emotion", label: "Smileys & emotion" });
    expect(data.list.length).toBeGreaterThan(1500);
    const thumbs = data.list.find((x) => x.e === "👍");
    expect(thumbs).toMatchObject({ name: "thumbs up", toneable: 1 });
    expect(data.groups.reduce((n, g) => n + g.items.length, 0)).toBe(data.list.length);
  });
  it("passes a failed read on", async () => {
    await expect(loadEmoji(async () => Promise.reject(new Error("HTTP 500")))).rejects.toThrow(
      "HTTP 500",
    );
  });
  it("ranks whole name words, then name prefixes, then keywords", async () => {
    const data = await loadEmoji(async () => RAW);
    const names = searchEmoji(data, "thumbs").map((x) => x.name);
    expect(names.slice(0, 2)).toEqual(["thumbs up", "thumbs down"]);
    expect(searchEmoji(data, "thu").map((x) => x.name)).toContain("thumbs up");
    expect(searchEmoji(data, "zzzz-no-such")).toEqual([]);
    // Accents fold: "pinata" finds "piñata".
    expect(searchEmoji(data, "pinata").map((x) => x.name)).toContain("piñata");
  });
});
