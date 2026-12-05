// SPDX-License-Identifier: MIT
/**
 * `chat/reactions.js`, the strip, chips and toggle every chat's reactions share: the Inbox pane and the agent and party
 * chat rows draw and toggle from this one module.
 */
import { describe, expect, it, vi } from "vitest";

import {
  createReactions,
  fillStrip,
  QUICK_REACTIONS,
  quickReactions,
  reactionBar,
  reactionChips,
  reactionGroups,
  reactorNames,
  stripEntry,
  syncStrip,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/reactions.js";

const rows = [
  { emoji: "👍", reactors: ["human", "builder"] },
  { emoji: "🦀", reactors: ["reviewer"] },
];

describe("reaction groups and chips", () => {
  it("groups by emoji, most reacted first, and marks mine", () => {
    const groups = reactionGroups(rows, "human", undefined);
    expect(groups.map((g) => [g.emoji, g.reactors.length, g.mine])).toEqual([
      ["👍", 2, true],
      ["🦀", 1, false],
    ]);
  });

  it("lays an unconfirmed toggle over what the engine reports", () => {
    const pending = new Map([["🦀", { mine: true, state: "pending" as const }]]);
    const groups = reactionGroups(rows, "human", pending);
    expect(groups.find((g) => g.emoji === "🦀")).toMatchObject({ mine: true, pending: true });
    const removing = new Map([["👍", { mine: false, state: "pending" as const }]]);
    expect(reactionGroups(rows, "human", removing).find((g) => g.emoji === "👍")?.mine).toBe(false);
  });

  it("names the reactors you first, and counts the rest", () => {
    const [first] = reactionGroups(rows, "human", undefined);
    expect(reactorNames(first, (r) => r.toUpperCase())).toBe("you and BUILDER");
    const many = { ...first, mine: true, reactors: ["human", "a", "b", "c", "d"] };
    expect(reactorNames(many, (r) => r)).toBe("you, a and 3 others");
  });

  it("draws one chip per group with a count, and folds past three into +n", () => {
    const groups = reactionGroups(rows, "human", undefined);
    const rx = reactionChips(groups, { key: 9 })!;
    const chips = [...rx.querySelectorAll<HTMLElement>("button.rx-chip")];
    expect(chips.map((c) => c.dataset.e)).toEqual(["👍", "🦀"]);
    expect(chips[0].classList.contains("mine")).toBe(true);
    expect(chips[0].querySelector(".n")?.textContent).toBe("2");
    expect(rx.dataset.key).toBe("9");
    const four = ["a", "b", "c", "d"].map((e) => ({ emoji: e + "️", reactors: ["x"] }));
    const folded = reactionChips(reactionGroups(four, "human", undefined), { key: 1 })!;
    expect(folded.querySelector<HTMLElement>(".more")?.textContent).toBe("+1");
    expect(reactionChips([], { key: 1 })).toBeNull();
  });
});

describe("the strip", () => {
  it("is recents first, padded with the quick list, deduped", () => {
    expect(quickReactions([["🦀", "crab", 0]], 3).map((e) => e[0])).toEqual(["🦀", "👍", "✅"]);
    expect(quickReactions([["👍", "thumbs up", 1]], 2).map((e) => e[0])).toEqual(["👍", "✅"]);
    expect(QUICK_REACTIONS).toHaveLength(6);
  });

  it("carries one button until filled, then the rest and All emoji", () => {
    const bar = reactionBar({ label: "your message", key: 4 });
    expect(bar.querySelectorAll("button")).toHaveLength(1);
    fillStrip(bar, { more: true });
    expect(bar.querySelectorAll("button[data-e]")).toHaveLength(6);
    expect(bar.querySelector(".more")?.getAttribute("aria-haspopup")).toBe("dialog");
    fillStrip(bar, { more: true });
    expect(bar.querySelectorAll(".more")).toHaveLength(1);
  });

  it("presses the buttons I reacted with and hands the toggle its entry", () => {
    const bar = reactionBar({ label: "x", key: 1 });
    fillStrip(bar, {});
    syncStrip(bar, { mine: new Set(["👍"]) });
    const first = bar.querySelector<HTMLElement>("button[data-e]")!;
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(first.title).toBe("Remove thumbs up");
    expect(stripEntry(first)).toEqual(["👍", "thumbs up", 1]);
  });
});

describe("the toggle", () => {
  const setup = (
    react: (k: string, e: string, remove: boolean) => Promise<unknown> = vi.fn(
      async () => undefined,
    ),
  ) => {
    const onChange = vi.fn();
    const remember = vi.fn();
    const announce = vi.fn();
    const onFail = vi.fn();
    const r = createReactions({ react, onChange, remember, announce, onFail });
    return { r, react, onChange, remember, announce, onFail };
  };

  it("adds a reaction I do not have and removes one I have", async () => {
    const { r, react, remember } = setup();
    await r.toggle(7, rows, "🦀", { entry: ["🦀", "crab", 0] });
    expect(react).toHaveBeenLastCalledWith("7", "🦀", false);
    expect(remember).toHaveBeenCalledWith(["🦀", "crab", 0]);
    await r.toggle(7, rows, "👍");
    expect(react).toHaveBeenLastCalledWith("7", "👍", true);
    expect(remember).toHaveBeenCalledTimes(1);
  });

  it("shows the toggle at once and holds it until a read after the save lands", async () => {
    const { r } = setup();
    const before = r.mark();
    await r.toggle(7, rows, "🦀");
    expect(r.mine(7, rows).has("🦀")).toBe(true);
    r.settle(before, new Set(["7"]));
    expect(r.mine(7, rows).has("🦀")).toBe(true);
    r.settle(r.mark(), new Set(["7"]));
    expect(r.has(7)).toBe(false);
    expect(r.mine(7, rows).has("🦀")).toBe(false);
  });

  it("shows a refused toggle as failed, and retries the same intent", async () => {
    const react = vi
      .fn<(k: string, e: string, remove: boolean) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("no"))
      .mockResolvedValue(undefined);
    const { r, announce, onFail } = setup(react);
    await r.toggle(7, rows, "🦀");
    expect(onFail).toHaveBeenCalledWith("no", "🦀");
    expect(announce).toHaveBeenLastCalledWith("Reaction not saved");
    expect(r.failure(7, rows)).toEqual({ emoji: "🦀", reason: "no" });
    r.retry(7, rows, "🦀");
    await vi.waitFor(() => expect(react).toHaveBeenCalledTimes(2));
    expect(react).toHaveBeenLastCalledWith("7", "🦀", false);
  });
});
