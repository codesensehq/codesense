// SPDX-License-Identifier: MIT
/**
 * Source guard: with the bottom slot on, the bottom no longer holds the Agents dock column or its
 * toggle; Live agents is the one live-agents list there. `<BottomAgentsDock` is mounted nowhere.
 * `<AgentsList` is mounted only by the classic dock host, which draws when the bottom slot is off.
 * The toggle is mounted only behind the bottom slot being off.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name) ? [path] : [];
  });
}

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
const mounting = (tag: string) =>
  sources(src)
    .filter((file) => new RegExp(`<${tag}\\b`).test(code(readFileSync(file, "utf8"))))
    .map((file) => file.slice(src.length + 1));

describe("the bottom slot has no Agents dock", () => {
  it("mounts BottomAgentsDock nowhere", () => {
    expect(mounting("BottomAgentsDock")).toEqual([]);
  });

  it("mounts AgentsList only in the classic dock host (and the unmounted bottom dock file)", () => {
    expect(mounting("AgentsList")).toEqual([
      "shell/components/bottom-agents-dock.tsx",
      "shell/slots/dock-slot-host.tsx",
    ]);
  });

  it("mounts AgentsDockToggle only behind the bottom slot being off", () => {
    const tray = code(
      readFileSync(resolve(src, "viewer/components/shared-workspace-tray.tsx"), "utf8"),
    );
    expect(mounting("AgentsDockToggle")).toEqual(["viewer/components/shared-workspace-tray.tsx"]);
    const mounts = tray.match(/<AgentsDockToggle\b/g) ?? [];
    const guarded = tray.match(/!bottomSlot\s*(?:&&|\?)\s*<AgentsDockToggle\b/g) ?? [];
    expect(guarded).toHaveLength(mounts.length);
  });
});
