// SPDX-License-Identifier: MIT
import { openSettingsTab } from "@/features/settings/lib/open-settings-tab";
import { gifPickedArgs, gifSearchArgs, isGifProvider } from "@/shared/lib/gif-args";
import { GIF_PROVIDER_IDS } from "@/shared/lib/gif-providers";
import { useLocalProfileStore } from "@/shared/stores/local-profile-store";
import {
  gifPicked,
  gifProviderPage,
  gifSearchPage,
  type GifProvider,
  type InboxTeam,
} from "@/tauri/commands";
import type { GifPickerAct } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/gif-picker.js";

/**
 * The workspace chat composer's side of the kit GIF picker: an `act` over the existing GIF
 * commands for one room's team, and the consent the picker asks for, kept on this computer per
 * signed-in profile. Nothing reaches a provider before the person allows it: the picker asks
 * first, and the adapter refuses a search or pick for a provider the store hasn't granted.
 */

/** What the picker reads as `ui:gif`: only a literal `true` allows a provider. */
export interface GifConsentState {
  consent: Partial<Record<GifProvider, true>>;
}

const STORAGE_PREFIX = "codesense.gif-consent.";

/** The signed-in profile on this computer, or null before one is active. */
const currentOwner = (): string | null =>
  useLocalProfileStore.getState().status?.active?.principal ?? null;

/** The owner's consent. No owner, or a missing, malformed or unreadable store, allows none. */
export function readGifConsent(owner: string | null = currentOwner()): GifConsentState {
  if (!owner) return { consent: {} };
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + owner);
    const parsed: unknown = raw && raw.length <= 1024 ? JSON.parse(raw) : null;
    const consent =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { consent?: unknown }).consent
        : null;
    if (!consent || typeof consent !== "object" || Array.isArray(consent)) return { consent: {} };
    const out: GifConsentState["consent"] = {};
    for (const p of GIF_PROVIDER_IDS) {
      if ((consent as Record<string, unknown>)[p] === true) out[p] = true;
    }
    return { consent: out };
  } catch {
    return { consent: {} };
  }
}

/** Merge `consent` into the owner's store: a provider set to `true` is granted, any other value
 *  revokes it, and providers it doesn't name keep their answer. Throws with no owner. */
export function writeGifConsent(consent: unknown, owner: string | null = currentOwner()): void {
  if (!owner) throw new Error("setUiState: no profile is signed in, so consent can't be kept");
  if (!consent || typeof consent !== "object" || Array.isArray(consent)) {
    throw new Error("setUiState: {patch:{consent}} must be an object of providers");
  }
  const next = { ...readGifConsent(owner).consent };
  for (const [p, value] of Object.entries(consent)) {
    if (!isGifProvider(p)) throw new Error(`setUiState: unknown GIF provider ${p}`);
    if (value === true) next[p] = true;
    else delete next[p];
  }
  localStorage.setItem(STORAGE_PREFIX + owner, JSON.stringify({ consent: next }));
}

/** What the composer hands the picker for one room. */
export interface GifAdapter {
  act: GifPickerAct;
  /** Read fresh on each open and before Allow, so another window's answer counts. */
  uiState: () => GifConsentState;
  openSettings: () => void;
}
export type GifAdapterFactory = (team: InboxTeam) => GifAdapter;

/** The copy the picker shows (its "Couldn't search" state) while no profile is signed in. */
export const NO_OWNER_MESSAGE = "Sign in to a profile to search for GIFs.";

function args(value: unknown, verb: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${verb}: args must be an object`);
  }
  return value as Record<string, unknown>;
}

function granted(provider: GifProvider | null, verb: string): GifProvider {
  if (!provider || !readGifConsent().consent[provider]) {
    throw new Error(`${verb}: GIF search with ${provider ?? "no provider"} isn't allowed yet`);
  }
  return provider;
}

/** The native adapter: `team` is the room team, the one every search and pick uses. */
export const nativeGifAdapter: GifAdapterFactory = (team) => ({
  act: async (verb, raw) => {
    const a = args(raw, verb);
    switch (verb) {
      case "gifProvider":
        // With no profile there is nowhere to keep consent: the picker shows its unavailable
        // state rather than the consent prompt.
        if (!currentOwner()) return { status: "error", error: "failed", message: NO_OWNER_MESSAGE };
        return gifProviderPage(team);
      case "gifSearch": {
        const { query, limit, provider } = gifSearchArgs(a, verb);
        if (query === null) throw new Error("gifSearch: the composer searches by {query}");
        return gifSearchPage(team, query, null, limit, granted(provider, verb));
      }
      case "gifPicked": {
        const { provider, id } = gifPickedArgs(a, verb);
        return gifPicked(granted(provider, verb), id);
      }
      case "setUiState": {
        if (a.topic !== "ui:gif") throw new Error("setUiState: the composer keeps only ui:gif");
        const patch = args(a.patch, verb);
        if (Object.keys(patch).some((k) => k !== "consent")) {
          throw new Error("setUiState: ui:gif takes only {consent}");
        }
        writeGifConsent(patch.consent);
        return null;
      }
      default:
        throw new Error(`${verb}: not a GIF picker verb`);
    }
  },
  uiState: () => readGifConsent(),
  openSettings: () => openSettingsTab("messaging", "gifSearch"),
});
