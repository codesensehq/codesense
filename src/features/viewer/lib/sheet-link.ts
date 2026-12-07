// SPDX-License-Identifier: MIT
const SAFE_LINK = /^(?:https?:|mailto:)/i;

/** An address a link may open: http, https or mailto, nothing else (not script, file or data). */
export function safeLink(target: unknown): string | undefined {
  if (typeof target !== "string") return undefined;
  const trimmed = target.trim();
  if (!SAFE_LINK.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
}
