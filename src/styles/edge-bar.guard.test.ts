// SPDX-License-Identifier: MIT
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { NAV_ROW } from "@/features/workspaces-nav/components/nav-row";
import { cssRules } from "@/test/css-rules";

/**
 * A mark along one edge of an element is its edge bar (`edge-bar.css`), never an inset
 * box-shadow: a one-sided inset shadow (`inset 0 -2px 0 …`, `inset 2px 0 0 …`, or Tailwind's
 * `shadow-[inset_0_-2px_0_…]`) follows the element's border radius and curls up at both ends.
 * An even ring (`inset 0 0 0 1px`) follows the radius on purpose and passes.
 */

const REPO = resolve(__dirname, "../..");
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const SOURCE = /\.(css|ts|tsx)$/;
const TEST = /\.test\.tsx?$/;

/** A one-sided inset shadow with no blur: one offset set, the other and the blur 0. */
const EDGE_SHADOW =
  /inset[\s_]+(?:-?[1-9][\d.]*px[\s_]+0[\s_]+0(?![\d.]*px)|0[\s_]+-?[1-9][\d.]*px[\s_]+0(?![\d.]*px))/;

/** Edge shadows that are not marks, each with why. */
const ALLOWED: Record<string, string> = {
  // A key cap's lower bevel: it rounds with the cap's corners, as a key's does.
  "src/styles/agent-launch.css": "inset 0 -1px 0",
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    // lstat: a symlink is never followed, so a dangling or cyclic link can't break the scan.
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...sourceFiles(abs));
    else if (SOURCE.test(name) && !TEST.test(name)) out.push(abs);
  }
  return out;
}

describe("edge marks", () => {
  it("are edge bars, never one-sided inset shadows", () => {
    const found: string[] = [];
    for (const abs of sourceFiles(join(REPO, "src"))) {
      const path = relative(REPO, abs);
      // Comments may name the shadows they replace: only code is read, line numbers kept.
      readFileSync(abs, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
        .replace(/^\s*\/\/.*$/gm, "")
        .split("\n")
        .forEach((line, i) => {
          const hit = line.match(EDGE_SHADOW);
          if (hit && !(ALLOWED[path] && hit[0].replace(/_/g, " ").startsWith(ALLOWED[path])))
            found.push(`${path}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(found).toEqual([]);
  });

  it("the pattern catches the shadows that curled, and passes an even ring", () => {
    for (const curl of [
      "inset 0 -2px 0 var(--ring)",
      "inset 2px 0 0 color-mix(in srgb, red 38%, transparent)",
      "shadow-[inset_0_-2px_0_var(--ring)]",
    ])
      expect(curl).toMatch(EDGE_SHADOW);
    for (const fine of ["inset 0 0 0 1px var(--border)", "0 2px 5px rgba(0, 0, 0, 0.28)"])
      expect(fine).not.toMatch(EDGE_SHADOW);
  });

  it("draw a straight bar clear of the corners, coloured only where a state sets it", () => {
    const rules = cssRules(readFileSync(join(REPO, "src/styles/edge-bar.css"), "utf8"));
    expect(rules.get(".cs-edge-bar-bottom::after")).toMatchObject({
      left: "var(--cs-edge-bar-inset, 6px)",
      right: "var(--cs-edge-bar-inset, 6px)",
      bottom: "0",
      height: "var(--cs-edge-bar-size, 2px)",
    });
    expect(rules.get(".cs-edge-bar-left::after")).toMatchObject({
      top: "var(--cs-edge-bar-inset, 6px)",
      bottom: "var(--cs-edge-bar-inset, 6px)",
      left: "0",
      width: "var(--cs-edge-bar-size, 2px)",
    });
    expect(rules.get(".cs-edge-bar-left::after")).toMatchObject({
      background: "var(--cs-edge-bar, transparent)",
      "pointer-events": "none",
    });
  });

  it("mark the Workspaces tree's trail with a nav row's left bar", () => {
    const rules = cssRules(readFileSync(join(REPO, "src/styles/viewer-themes.css"), "utf8"));
    const trail = rules.get(".cs-workspace-trail");
    expect(trail?.["--cs-edge-bar"]).toBe("color-mix(in srgb, var(--primary) 38%, transparent)");
    expect(trail?.["--cs-edge-bar-inset"]).toBe("4px");
    expect(trail?.["box-shadow"]).toBeUndefined();
    expect(NAV_ROW.split(" ")).toContain("cs-edge-bar-left");
  });
});
