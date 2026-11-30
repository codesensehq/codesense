// SPDX-License-Identifier: MIT
import type { GifProvider } from "@/tauri/commands";

/** The GIF providers a search or pick may name, as the kit picker's `GIF_PROVIDERS`. */
export const GIF_PROVIDERS: readonly GifProvider[] = ["giphy", "klipy"];

export const isGifProvider = (value: unknown): value is GifProvider =>
  GIF_PROVIDERS.includes(value as GifProvider);

/** An optional positive limit, floored; absent or null is undefined. */
export function optionalLimit(value: unknown, verb: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${verb}: limit, if present, must be a positive number`);
  }
  return Math.floor(value);
}

export interface GifSearchArgs {
  query: string | null;
  ids: string[] | null;
  limit: number | null;
  provider: GifProvider | null;
}

/** A GIF search's args, checked as both the frame bridge and the native composer take them:
 *  exactly one of `query` and `ids`, a positive `limit` and a known `provider` when present. */
export function gifSearchArgs(a: Record<string, unknown>, verb: string): GifSearchArgs {
  if (a.query != null && typeof a.query !== "string") {
    throw new Error(`${verb}: query, if present, must be a string`);
  }
  if (a.ids != null && (!Array.isArray(a.ids) || !a.ids.every((id) => typeof id === "string"))) {
    throw new Error(`${verb}: ids, if present, must be an array of GIF ids`);
  }
  const query = typeof a.query === "string" ? a.query : null;
  const ids = Array.isArray(a.ids) ? (a.ids as string[]) : null;
  if ((query === null) === (ids === null)) {
    throw new Error(`${verb}: pass exactly one of {query} and {ids}`);
  }
  const limit = optionalLimit(a.limit, verb) ?? null;
  if (a.provider != null && !isGifProvider(a.provider)) {
    throw new Error(`${verb}: provider, if present, must be 'giphy' or 'klipy'`);
  }
  return { query, ids, limit, provider: a.provider ?? null };
}

/** A pick's args: a known provider and a non-empty GIF id. */
export function gifPickedArgs(
  a: Record<string, unknown>,
  verb: string,
): { provider: GifProvider; id: string } {
  if (!isGifProvider(a.provider)) {
    throw new Error(`${verb}: {provider} must be 'giphy' or 'klipy'`);
  }
  if (typeof a.id !== "string" || !a.id) {
    throw new Error(`${verb}: {id} must be a GIF id from gifSearch`);
  }
  return { provider: a.provider, id: a.id };
}
