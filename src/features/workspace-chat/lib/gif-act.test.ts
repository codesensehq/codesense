// SPDX-License-Identifier: MIT
/**
 * The composer's GIF adapter and consent store, driven through the real kit picker: the `invoke`
 * spy is the consent guard, so no `gif_search_page` goes out before the person allows the provider.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const { openSettingsTab } = vi.hoisted(() => ({ openSettingsTab: vi.fn() }));
vi.mock("@/features/settings/lib/open-settings-tab", () => ({ openSettingsTab }));

import { useLocalProfileStore } from "@/shared/stores/local-profile-store";
import {
  GIF_DEBOUNCE_MS,
  GIF_MIN_QUERY,
  mountGifPicker,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/gif-picker.js";
import { nativeGifAdapter, readGifConsent, writeGifConsent } from "./gif-act";

const TEAM = { org: "acme", team: "core" };
const KEY = (owner: string) => `codesense.gif-consent.${owner}`;
const still = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
let provider: "giphy" | "klipy" = "giphy";

function signIn(principal: string | null) {
  useLocalProfileStore.setState({
    status: {
      active: principal ? { principal, displayName: "U", machineOwner: null } : null,
      profiles: [],
      privateAuthority: null,
    },
  });
}
const calls = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd);

function mount() {
  const adapter = nativeGifAdapter(TEAM);
  const el = document.createElement("form");
  const anchor = document.createElement("button");
  el.append(anchor);
  document.body.append(el);
  const picker = mountGifPicker(el, {
    act: adapter.act,
    uiState: adapter.uiState,
    openSettings: adapter.openSettings,
    anchor,
    styles: false,
  });
  const input = () => picker.root.querySelector<HTMLInputElement>(".gp-input")!;
  const type = async (text: string) => {
    input().value = text;
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(GIF_DEBOUNCE_MS);
  };
  const button = (label: string) =>
    [...picker.root.querySelectorAll<HTMLButtonElement>(".gp-body button")].find(
      (b) => b.textContent?.trim() === label,
    );
  const open = async () => {
    picker.open();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { adapter, picker, input, type, button, open };
}
const query = "x".repeat(GIF_MIN_QUERY + 2);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  provider = "giphy";
  signIn("100");
  invoke.mockReset();
  openSettingsTab.mockReset();
  invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "gif_provider_page") return { status: "ok", provider };
    if (cmd === "gif_search_page")
      return {
        status: "ok",
        provider: args.provider,
        candidates: [
          {
            provider: args.provider,
            id: "g1",
            title: "Ship it",
            url: "https://media.giphy.com/media/g1/giphy.gif",
            previewUrl: "",
            width: 4,
            height: 3,
            autoLoads: false,
            previewData: still,
          },
        ],
      };
    if (cmd === "gif_picked") return { status: "ok" };
    throw new Error(`unexpected ${cmd}`);
  });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("consent gate through the real picker", () => {
  it("sends no search before Allow and one after", async () => {
    const w = mount();
    await w.open();
    expect(w.button("Allow search")).toBeDefined();
    await w.type(query);
    expect(calls("gif_search_page")).toHaveLength(0);
    w.button("Allow search")!.click();
    await vi.advanceTimersByTimeAsync(0);
    await w.type(query);
    expect(calls("gif_search_page")).toEqual([
      [
        "gif_search_page",
        { team: TEAM, query, ids: null, limit: 10, provider: "giphy", cursor: null },
      ],
    ]);
    expect(readGifConsent("100")).toEqual({ consent: { giphy: true } });
  });

  it("goes straight to search on a second open after Allow", async () => {
    const w = mount();
    await w.open();
    w.button("Allow search")!.click();
    await vi.advanceTimersByTimeAsync(0);
    w.picker.close();
    await w.open();
    expect(w.button("Allow search")).toBeUndefined();
    expect(w.input().disabled).toBe(false);
  });

  it("asks again for another provider and keeps both answers", async () => {
    writeGifConsent({ giphy: true }, "100");
    provider = "klipy";
    const w = mount();
    await w.open();
    expect(w.button("Allow search")).toBeDefined();
    await w.type(query);
    expect(calls("gif_search_page")).toHaveLength(0);
    w.button("Allow search")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(readGifConsent("100")).toEqual({ consent: { giphy: true, klipy: true } });
  });

  it("honours a consent another window wrote between two opens", async () => {
    const w = mount();
    await w.open();
    expect(w.button("Allow search")).toBeDefined();
    w.picker.close();
    localStorage.setItem(KEY("100"), JSON.stringify({ consent: { giphy: true } }));
    await w.open();
    expect(w.button("Allow search")).toBeUndefined();
    await w.type(query);
    expect(calls("gif_search_page")).toHaveLength(1);
  });

  it("honours a revoke written to the store before the next search", async () => {
    writeGifConsent({ giphy: true }, "100");
    const w = mount();
    await w.open();
    localStorage.setItem(KEY("100"), JSON.stringify({ consent: {} }));
    await w.type(query);
    expect(calls("gif_search_page")).toHaveLength(0);
  });

  it("Open Settings opens Settings at GIF search", () => {
    nativeGifAdapter(TEAM).openSettings();
    expect(openSettingsTab).toHaveBeenCalledWith("messaging", "gifSearch");
  });
});

describe("fails closed", () => {
  it.each([
    ["missing", null],
    ["malformed JSON", "{"],
    ["a non-true value", JSON.stringify({ consent: { giphy: "yes" } })],
    ["an array", JSON.stringify({ consent: ["giphy"] })],
  ])("allows none with a %s store", (_label, raw) => {
    if (raw !== null) localStorage.setItem(KEY("100"), raw);
    expect(readGifConsent("100")).toEqual({ consent: {} });
  });

  it("allows none when localStorage throws", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      expect(readGifConsent("100")).toEqual({ consent: {} });
    } finally {
      spy.mockRestore();
    }
  });

  it("with no owner: the unavailable state, no consent prompt, and consent writes reject", async () => {
    signIn(null);
    const w = mount();
    await w.open();
    expect(w.button("Allow search")).toBeUndefined();
    expect(w.picker.root.querySelector(".gp-body")!.textContent).toContain("Sign in to a profile");
    expect(calls("gif_provider_page")).toHaveLength(0);
    await expect(
      w.adapter.act("setUiState", { topic: "ui:gif", patch: { consent: { giphy: true } } }),
    ).rejects.toThrow("no profile");
    expect(localStorage.length).toBe(0);
  });

  it("owner B starts with no consent", async () => {
    writeGifConsent({ giphy: true }, "100");
    signIn("200");
    const w = mount();
    await w.open();
    expect(w.button("Allow search")).toBeDefined();
  });
});

describe("the adapter", () => {
  it("maps each verb to its command with the room team", async () => {
    writeGifConsent({ giphy: true }, "100");
    const { act } = nativeGifAdapter(TEAM);
    await act("gifProvider", {});
    await act("gifSearch", { query: "cat", limit: 5, provider: "giphy" });
    await act("gifPicked", { provider: "giphy", id: "g1" });
    expect(invoke.mock.calls).toEqual([
      ["gif_provider_page", { team: TEAM }],
      [
        "gif_search_page",
        { team: TEAM, query: "cat", ids: null, limit: 5, provider: "giphy", cursor: null },
      ],
      ["gif_picked", { provider: "giphy", id: "g1" }],
    ]);
  });

  it("refuses an ungranted provider's search and pick", async () => {
    writeGifConsent({ giphy: true }, "100");
    const { act } = nativeGifAdapter(TEAM);
    await expect(act("gifSearch", { query: "cat", provider: "klipy" })).rejects.toThrow(
      "isn't allowed",
    );
    await expect(act("gifSearch", { query: "cat" })).rejects.toThrow("isn't allowed");
    await expect(act("gifPicked", { provider: "klipy", id: "g1" })).rejects.toThrow(
      "isn't allowed",
    );
    expect(calls("gif_search_page")).toHaveLength(0);
    expect(calls("gif_picked")).toHaveLength(0);
  });

  it("checks args with the shared helper", async () => {
    writeGifConsent({ giphy: true }, "100");
    const { act } = nativeGifAdapter(TEAM);
    await expect(act("gifSearch", { query: 3, provider: "giphy" })).rejects.toThrow(
      "query, if present, must be a string",
    );
    await expect(act("gifSearch", { ids: ["a"], provider: "giphy" })).rejects.toThrow(
      "searches by {query}",
    );
    await expect(act("gifPicked", { provider: "tenor", id: "x" })).rejects.toThrow(
      "must be 'giphy' or 'klipy'",
    );
  });

  it("merges a consent patch over the other provider's answer", async () => {
    const { act } = nativeGifAdapter(TEAM);
    await act("setUiState", { topic: "ui:gif", patch: { consent: { giphy: true } } });
    await act("setUiState", { topic: "ui:gif", patch: { consent: { klipy: true } } });
    expect(readGifConsent("100")).toEqual({ consent: { giphy: true, klipy: true } });
    await act("setUiState", { topic: "ui:gif", patch: { consent: { giphy: false } } });
    expect(readGifConsent("100")).toEqual({ consent: { klipy: true } });
  });

  it.each([
    ["sendAsHuman", {}],
    ["openGifSettings", {}],
    ["setUiState", { topic: "ui:other", patch: {} }],
    ["setUiState", { topic: "ui:gif", patch: { consent: {}, other: 1 } }],
    ["setUiState", { topic: "ui:gif", patch: { consent: { tenor: true } } }],
  ])("rejects %s %j", async (verb, a) => {
    await expect(nativeGifAdapter(TEAM).act(verb, a)).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
});
