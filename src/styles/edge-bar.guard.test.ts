// SPDX-License-Identifier: MIT
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { NAV_ROW, NAV_ROW_TRAIL } from "@/features/workspaces-nav/components/nav-row";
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

const SEP = String.raw`[\s_]+`;
const UNIT = String.raw`(?:px|rem|em)`;
const ZERO = String.raw`-?0+(?:\.0+)?${UNIT}?`;
const NONZERO = String.raw`-?(?:0*[1-9]\d*(?:\.\d+)?|0*\.\d*[1-9]\d*)${UNIT}`;
/** A one-sided inset shadow: of its two offsets one is set and one is 0, with no blur or a 0
 *  blur, and no spread after (that would be a ring). */
const EDGE_SHADOW = new RegExp(
  `inset${SEP}(?:${ZERO}${SEP}${NONZERO}|${NONZERO}${SEP}${ZERO})(?:${SEP}${ZERO})?(?!${SEP}-?[\\d.])`,
);

/** Edge shadows that are not marks: the exact declaration, each with why. */
const ALLOWED: Record<string, string[]> = {
  // A key cap's lower bevel: it rounds with the cap's corners, as a key's does.
  "src/styles/agent-launch.css": [
    "box-shadow: inset 0 -1px 0 color-mix(in oklab, var(--foreground) 14%, transparent);",
  ],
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

/** The code of `text`, comments blanked so they may name the shadows they replace, line numbers
 *  kept. A stylesheet's comments are all `/* … *\/`; in a script only whole comment lines go, so
 *  a `/*` inside a string never hides code. */
function codeOf(path: string, text: string): string[] {
  const blank = (comment: string) => comment.replace(/[^\n]/g, " ");
  if (path.endsWith(".css")) return text.replace(/\/\*[\s\S]*?\*\//g, blank).split("\n");
  return text.split("\n").map((line) => (/^\s*(\/\/|\/\*|\*)/.test(line) ? "" : line));
}

/** The one-sided inset shadows in `path`'s code, as `path:line: text`. */
function edgeShadowsIn(path: string, text: string): string[] {
  const found: string[] = [];
  codeOf(path, text).forEach((line, i) => {
    if (EDGE_SHADOW.test(line) && !ALLOWED[path]?.includes(line.trim()))
      found.push(`${path}:${i + 1}: ${line.trim()}`);
  });
  return found;
}

/** `edge-bar.css`'s rules: they sit in the components layer, read as top-level ones. */
function edgeBarRules() {
  const css = readFileSync(join(REPO, "src/styles/edge-bar.css"), "utf8");
  return cssRules(css.replace(/@layer components\s*\{([\s\S]*)\}\s*$/, "$1"));
}

describe("edge marks", () => {
  it("are edge bars, never one-sided inset shadows", () => {
    const found = sourceFiles(join(REPO, "src")).flatMap((abs) =>
      edgeShadowsIn(relative(REPO, abs), readFileSync(abs, "utf8")),
    );
    expect(found).toEqual([]);
  });

  it("the pattern catches every spelling of a one-sided inset shadow, and passes a ring", () => {
    for (const curl of [
      "inset 0 -2px 0 var(--ring)",
      "inset 0px -2px 0 var(--ring)",
      "inset 0 -2px var(--ring)",
      "inset 0 -0.125rem 0 red",
      "inset 0 0.5px 0 red",
      "inset 2px 0 0 color-mix(in srgb, red 38%, transparent)",
      "shadow-[inset_0_-2px_0_var(--ring)]",
    ])
      expect(curl).toMatch(EDGE_SHADOW);
    for (const fine of [
      "inset 0 0 0 1px var(--border)",
      "inset 0 0 0 1.5px var(--ring)",
      "shadow-[inset_0_0_0_1px_var(--border)]",
      "0 2px 5px rgba(0, 0, 0, 0.28)",
    ])
      expect(fine).not.toMatch(EDGE_SHADOW);
  });

  it("reads code, not comments, and allows only the exact declarations listed", () => {
    const css = "/* was inset 0 -2px 0 red */\n.a { box-shadow: inset 0 -2px 0 red; }";
    expect(edgeShadowsIn("src/x.css", css)).toEqual([
      "src/x.css:2: .a { box-shadow: inset 0 -2px 0 red; }",
    ]);
    // A `/*` in a string hides nothing after it.
    const tsx = 'const glob = "src/*.css";\nconst c = "shadow-[inset_0_-2px_0_red]";';
    expect(edgeShadowsIn("src/x.tsx", tsx)).toHaveLength(1);
    // The allow-list names a declaration, not a file.
    const launch = "src/styles/agent-launch.css";
    expect(edgeShadowsIn(launch, `.k {\n  ${ALLOWED[launch][0]}\n}`)).toEqual([]);
    expect(edgeShadowsIn(launch, ".m { box-shadow: inset 0 -1px 0 var(--ring); }")).toHaveLength(1);
  });

  it("draw a straight bar clear of the corners, painted on both sides", () => {
    const rules = edgeBarRules();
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
    for (const side of [".cs-edge-bar-bottom::after", ".cs-edge-bar-left::after"])
      expect(rules.get(side)).toMatchObject({
        content: '""',
        position: "absolute",
        background: "var(--cs-edge-bar, transparent)",
        "pointer-events": "none",
      });
  });

  it("start unset on every bar, so an outer bar's colour or inset never reaches an inner one", () => {
    const css = readFileSync(join(REPO, "src/styles/edge-bar.css"), "utf8");
    const reset = css.match(/:where\(\.cs-edge-bar-bottom, \.cs-edge-bar-left\)\s*\{([^}]*)\}/);
    expect(reset?.[1]).toMatch(/--cs-edge-bar:\s*initial/);
    expect(reset?.[1]).toMatch(/--cs-edge-bar-inset:\s*initial/);
    expect(reset?.[1]).toMatch(/--cs-edge-bar-size:\s*initial/);
    // Registered non-inherited, the value would never reach the bar's `::after`.
    expect(css).not.toMatch(/@property\s+--cs-edge-bar/);
  });

  it("mark the Workspaces tree's trail with a left bar on its rows only", () => {
    const rules = cssRules(readFileSync(join(REPO, "src/styles/viewer-themes.css"), "utf8"));
    const trail = rules.get(".cs-workspace-trail");
    expect(trail?.["--cs-edge-bar"]).toBe("color-mix(in srgb, var(--primary) 38%, transparent)");
    expect(trail?.["--cs-edge-bar-inset"]).toBe("4px");
    expect(trail?.["box-shadow"]).toBeUndefined();
    expect(NAV_ROW_TRAIL.split(" ")).toEqual(["cs-workspace-trail", "cs-edge-bar-left"]);
    expect(NAV_ROW.split(" ")).not.toContain("cs-edge-bar-left");
  });
});
