// SPDX-License-Identifier: MIT
import type { GifProvider } from "@/tauri/commands";
import { GIF_PROVIDER_IDS } from "./gif-providers";

/** A bridge verb's args as an object (`undefined`/`null` → `{}`), or a shape error. */
export function argObject(args: unknown, verb: string): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new Error(`${verb}: args must be an object`);
  }
  return args as Record<string, unknown>;
}

/** A provider a search or pick may name (the kit picker's `GIF_PROVIDERS`). */
export const isGifProvider = (value: unknown): value is GifProvider =>
  (GIF_PROVIDER_IDS as readonly unknown[]).includes(value);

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
  /** Where the next page of a `query` search starts: the `next` an earlier result returned. */
  cursor: number | null;
}

/** An optional page cursor: a positive whole number (GIPHY's offset, KLIPY's page); absent or null is undefined. */
export function optionalCursor(value: unknown, verb: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${verb}: cursor, if present, must be a positive whole number`);
  }
  return value;
}

/** A GIF search's args, checked as both the frame bridge and the native composer take them:
 *  exactly one of `query` and `ids`, a positive `limit`, a known `provider` and a `cursor` (with a
 *  `query` only) when present. */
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
  const cursor = optionalCursor(a.cursor, verb) ?? null;
  if (cursor !== null && query === null) {
    throw new Error(`${verb}: cursor pages a {query} search, not {ids}`);
  }
  return { query, ids, limit, provider: a.provider ?? null, cursor };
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
