// SPDX-License-Identifier: MIT
/**
 * Whether this build has the browser engine, read once per window, and a new Browser tab's key.
 */
import { useEffect, useState } from "react";

import { tileKeyOf } from "@/shared/tiling/tile-kinds";

import { browserEngineStatus, type BrowserEngineStatus } from "./browser-commands";

let status: Promise<BrowserEngineStatus> | null = null;

/** The engine's status, asked once. */
export function engineStatus(): Promise<BrowserEngineStatus> {
  status ??= browserEngineStatus().catch((e: unknown) => ({ available: false, reason: String(e) }));
  return status;
}

/** The engine's status, null until read. */
export function useBrowserEngine(): BrowserEngineStatus | null {
  const [value, setValue] = useState<BrowserEngineStatus | null>(null);
  useEffect(() => {
    let live = true;
    void engineStatus().then((s) => live && setValue(s));
    return () => {
      live = false;
    };
  }, []);
  return value;
}

/** A new Browser tab's key: `browser:` and a random local id. */
export function newBrowserKey(): string {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    (b % 36).toString(36),
  ).join("");
  return tileKeyOf({ kind: "browser", id });
}
