// SPDX-License-Identifier: MIT
import type { BuildInfo } from "@/tauri/commands";

/** The About line's build id: `0.1.1 · 6de0eff5f · browser-engine · 2026-12-10 22:00`. */
export function buildLine(id: BuildInfo): string {
  const when =
    id.builtAt === "unknown" ? "unknown" : id.builtAt.replace("T", " ").replace(/Z$/, "");
  return [id.version, id.sha, ...id.features, when].join(" · ");
}

/** What a click copies: the line, plus the branch and profile an agent needs to match a build. */
export function buildCopy(id: BuildInfo): string {
  const utc = id.builtAt === "unknown" ? "" : " UTC";
  return `CodeSense ${buildLine(id)}${utc} (branch ${id.branch}, ${id.profile})`;
}
