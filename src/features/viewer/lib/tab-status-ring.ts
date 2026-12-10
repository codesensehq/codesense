// SPDX-License-Identifier: MIT
/**
 * The ring an agent chat tab's face wears for its status, from the same mark the agents list
 * reads (`useScopeMark` over the session's projected `effectiveStatus`): green with a slight
 * pulse while it works (the only one that moves), steady yellow when it needs you, steady green
 * when it is ready, red when it failed, grey when it stopped, and none while idle or unknown.
 */
import type { StatusMarkKind } from "@/shared/lib/status-mark";

export type TabRing = "working" | "needs" | "ready" | "failed" | "stopped";

export function tabRingOf(mark: StatusMarkKind | null | undefined): TabRing | null {
  switch (mark) {
    case "thinking":
    case "tool":
      return "working";
    case "question":
    case "permission":
    case "blocked":
    case "stalled":
      return "needs";
    case "ready":
      return "ready";
    case "crashed":
    case "error":
      return "failed";
    case "ended":
      return "stopped";
    default:
      return null;
  }
}
