// SPDX-License-Identifier: MIT
/**
 * The addresses Browser tabs opened, in this window's browser storage: each tab's last (so an
 * Undo of a close reopens it there), and the recent sites the start page lists. A convenience
 * only: empty storage, or storage that throws, gives none.
 */

const RECENT = "codesense.browser.recent";
const LAST = "codesense.browser.last:";
const MAX_RECENT = 8;

function read(name: string): string | null {
  try {
    return window.localStorage.getItem(name);
  } catch {
    return null;
  }
}

function write(name: string, value: string): void {
  try {
    window.localStorage.setItem(name, value);
  } catch {
    // Storage is a convenience: without it nothing is remembered.
  }
}

/** The sites opened recently, newest first, one per host. */
export function recentSites(): string[] {
  try {
    const list: unknown = JSON.parse(read(RECENT) ?? "[]");
    return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.host : null;
  } catch {
    return null;
  }
}

/** Records that tab `key` is at `url`. */
export function rememberAddress(key: string, url: string): void {
  write(LAST + key, url);
  const host = hostOf(url);
  if (!host) return;
  const site = new URL(url).origin;
  const rest = recentSites().filter((u) => hostOf(u) !== host);
  write(RECENT, JSON.stringify([site, ...rest].slice(0, MAX_RECENT)));
}

/** Where tab `key` last was, or null for a tab that never went anywhere. */
export function lastAddressOf(key: string): string | null {
  return read(LAST + key);
}
