// SPDX-License-Identifier: MIT
/**
 * `chat/emoji-core.js`, the pure emoji helpers the kit's picker and the app's composers and rows share: which text is a
 * lone emoji (with and without `Intl.Segmenter`), inserting at the caret, reading and searching the kit's emoji data, the `:` shortcode
 * at a caret and what it matches, and the skin tone on a glyph.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  insertAt,
  isLoneEmoji,
  loadEmoji,
  namesAll,
  searchEmoji,
  shortcodeAt,
  shortcodeMatches,
  shortcodeOpening,
  withTone,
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

describe("shortcodeAt", () => {
  const at = (text: string) => {
    const caret = text.indexOf("|");
    return shortcodeAt(text.replace("|", ""), caret);
  };
  it("finds `:` and two or more letters before the caret, at the start or after whitespace", () => {
    expect(at(":pa|")).toEqual({ start: 0, end: 3, query: "pa" });
    expect(at("Merged and green :party|")).toEqual({ start: 17, end: 23, query: "party" });
    expect(at("one\n:thumbs|")).toEqual({ start: 4, end: 11, query: "thumbs" });
    expect(at("so\t:tada| now")).toEqual({ start: 3, end: 8, query: "tada" });
  });
  it("takes accents, digits after the letters, and _ or - between words", () => {
    expect(at(":piñ|")?.query).toBe("piñ");
    expect(at(":thumbs_up|")?.query).toBe("thumbs_up");
    expect(at(":keycap-1|")?.query).toBe("keycap-1");
  });
  it.each([
    ["12:30|", "a time"],
    ["http://x|", "a URL"],
    ["see http:ab|", "a scheme"],
    [":a|", "one letter"],
    ["a:bc|", "after a word character"],
    [":|", "a bare colon"],
    [":12|", "digits"],
    [":_ab|", "not a letter first"],
    ["::ab|", "after another colon"],
    [":party:|", "a closed shortcode"],
    [":party |", "a space after it"],
  ])("does not trigger for %j (%s)", (text) => {
    expect(at(text)).toBeNull();
  });
  it("does not trigger with the caret inside a word", () => {
    expect(at(":par|ty")).toBeNull();
    expect(at(":pa|rty now")).toBeNull();
    // A word after a space, or punctuation, ends it.
    expect(at(":party| now")).toEqual({ start: 0, end: 6, query: "party" });
    expect(at(":party|, now")).toEqual({ start: 0, end: 6, query: "party" });
  });
  it("is null for a caret outside the value", () => {
    expect(shortcodeAt(":party", -1)).toBeNull();
    expect(shortcodeAt(":party", 99)).toBeNull();
    expect(shortcodeAt(":party", Number.NaN)).toBeNull();
  });
});

describe("shortcodeOpening", () => {
  it("agrees with shortcodeAt on where a shortcode starts, cut to its colon and first letter", () => {
    for (const text of [":pa|", "Merged and green :party|", "one\n:thumbs|", "so\t:tada| now"]) {
      const { start } = shortcodeAt(text.replace("|", ""), text.indexOf("|"))!;
      const cut = text.slice(0, start + 2);
      expect(shortcodeOpening(cut, cut.length)).toBe(start);
      expect(shortcodeOpening(cut, cut.length - 1)).toBe(start);
    }
  });
  it.each(["12:", "a:", "12:3", "a:b", ":ab", "::", "x"])("is -1 for %j", (text) => {
    expect(shortcodeOpening(text, text.length)).toBe(-1);
  });
  it("is -1 for a caret outside the value", () => {
    expect(shortcodeOpening(":", -1)).toBe(-1);
    expect(shortcodeOpening(":", 2)).toBe(-1);
  });
  it("rejects 12: and a: as shortcodeAt does", () => {
    expect(shortcodeAt("12:ab", 5)).toBeNull();
    expect(shortcodeAt("a:ab", 4)).toBeNull();
  });
});

describe("namesAll", () => {
  it("is true when every word is a whole name word", async () => {
    const data = await loadEmoji(async () => RAW);
    const dog = data.list.find((x) => x.name === "hot dog")!;
    expect(namesAll(dog, ["dog"])).toBe(true);
    expect(namesAll(dog, ["hot", "dog"])).toBe(true);
    expect(namesAll(dog, ["do"])).toBe(false);
    expect(namesAll(dog, ["dog", "face"])).toBe(false);
  });
});

describe("shortcodeMatches", () => {
  it("lists up to six, names first, then keywords, with the keyword when it caused the match", async () => {
    const data = await loadEmoji(async () => RAW);
    expect(shortcodeMatches(data, "party").map((m) => [m.item.e, m.keyword])).toEqual([
      ["🎉", null],
      ["🥳", null],
    ]);
    const celebrate = shortcodeMatches(data, "celebrat");
    expect(celebrate).toHaveLength(6);
    expect(celebrate[0]).toMatchObject({ item: { name: "raising hands" }, keyword: "celebration" });
    expect(celebrate.every((m) => m.keyword?.startsWith("celebrat"))).toBe(true);
    // ":thumbs" finds 👍 first.
    expect(shortcodeMatches(data, "thumbs")[0]!.item.e).toBe("👍");
    expect(shortcodeMatches(data, "celebrat", 3)).toHaveLength(3);
  });
  it("puts whole-word names first, shortest first, so the plain name wins", async () => {
    const data = await loadEmoji(async () => RAW);
    expect(searchEmoji(data, "fire")[0]!.name).toBe("heart on fire");
    expect(shortcodeMatches(data, "fire")[0]!.item.e).toBe("🔥");
    // "heart" is a whole word of a dozen names before "red heart" in CLDR order.
    expect(searchEmoji(data, "heart")[0]!.name).toBe("smiling face with heart-eyes");
    expect(shortcodeMatches(data, "heart")[0]!.item.e).toBe("❤️");
    expect(shortcodeMatches(data, "cat")[0]!.item.name).toBe("cat");
    // Prefix-only names still follow the whole-word ones.
    expect(shortcodeMatches(data, "dog").map((m) => m.item.name)).toEqual([
      "dog",
      "hot dog",
      "dog face",
      "guide dog",
      "service dog",
      "bone",
    ]);
  });
  it("marks the typed part of the name", async () => {
    const data = await loadEmoji(async () => RAW);
    const [popper, partying] = shortcodeMatches(data, "party");
    expect(popper!.mark).toEqual([0, 5]);
    expect(partying!.mark).toEqual([0, 5]);
    const [face] = shortcodeMatches(data, "grinning_fa");
    expect(face!.item.name).toBe("grinning face");
    expect(face!.mark).toEqual([0, 8]);
    const pinata = shortcodeMatches(data, "pinat").find((m) => m.item.name === "piñata");
    expect(pinata!.mark).toEqual([0, 5]);
  });
  it("reads _ and - as spaces, and finds nothing for nonsense", async () => {
    const data = await loadEmoji(async () => RAW);
    expect(shortcodeMatches(data, "thumbs_down")[0]!.item.e).toBe("👎");
    expect(shortcodeMatches(data, "zzqx")).toEqual([]);
  });
});

describe("withTone", () => {
  it("adds a skin tone to a toneable emoji, and leaves the rest", () => {
    expect(withTone("👍", 1, 3)).toBe("👍🏽");
    expect(withTone("✌️", 1, 5)).toBe("✌🏿");
    expect(withTone("👍", 1, 0)).toBe("👍");
    expect(withTone("🎉", 0, 3)).toBe("🎉");
    expect(withTone("🧑‍🤝‍🧑", ["a", "b", "c", "d", "e"], 2)).toBe("b");
  });
});
