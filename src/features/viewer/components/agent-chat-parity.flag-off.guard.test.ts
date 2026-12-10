// SPDX-License-Identifier: MIT
/**
 * With the tiles flag off, none of the agent tile's chat parts mount: the agent tab's face and its
 * folded and live marks, the Dev | Party rooms, the activity
 * row, the closed composer, the caught-up pill and the first-new-line marker under it. Each is set
 * or drawn by tile files only (the agent tile body, and a workspace leaf's body for the activity
 * row and the chat's extras), and those files mount only under the tile host, whose one mount site reads the flag
 * (`tile-host-mount.test.tsx`). Today's chat overlay, switch and tab bar without these props are
 * checked as before in their own tests.
 */
import { readdirSync, readFileSync } from "fs";
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [relative(ROOT, full).split("\\").join("/")]
      : [];
  });
}

const FILES = sources(join(ROOT, "src")).map((file) => ({
  file,
  text: readFileSync(join(ROOT, file), "utf8"),
}));

/** The files outside `home` whose code matches `pattern`. */
const usersOf = (pattern: RegExp, home: string) =>
  FILES.filter(({ file, text }) => file !== home && pattern.test(text))
    .map(({ file }) => file)
    .sort();

const V = "src/features/viewer/components";

describe("the agent tile's chat parts have tile-only callers", () => {
  it.each([
    [
      "the agent tab's face",
      /\bAgentTabIcon\b/,
      `${V}/agent-tab-face.tsx`,
      [`${V}/tile-tab-bar.tsx`],
    ],
    [
      "+N's most urgent mark",
      /\bFoldedTabsMark\b/,
      `${V}/tile-tab-folded-mark.tsx`,
      [`${V}/tile-tab-bar.tsx`],
    ],
    [
      "a tab's live detail and arrival",
      /\buse(TileTabDetails|TrackTabArrivals)\b/,
      "src/features/viewer/lib/tile-tab-live.ts",
      [`${V}/tile-tab-bar.tsx`],
    ],
    [
      "the activity row",
      /\bAgentActivityRow\b/,
      `${V}/agent-activity-row.tsx`,
      [`${V}/agent-tile-body.tsx`, `${V}/workspace-terminal-panels.tsx`],
    ],
    [
      "the closed composer",
      /\bCrashedComposer\b/,
      `${V}/agent-activity-row.tsx`,
      [`${V}/agent-tile-body.tsx`],
    ],
    [
      "the caught-up pill",
      /\bAgentCaughtUpPill\b/,
      `${V}/agent-caught-up-pill.tsx`,
      [`${V}/agent-tile-body.tsx`],
    ],
    [
      "the first-run tip",
      /\bAgentFlipHint\b/,
      `${V}/agent-flip-hint.tsx`,
      [`${V}/agent-tile-body.tsx`],
    ],
    [
      "the chat's extras",
      /ChatOverlayExtrasContext\.Provider/,
      "src/features/inbox/components/chat-overlay-extras.ts",
      [`${V}/agent-tile-body.tsx`, `${V}/workspace-terminal-panels.tsx`],
    ],
    [
      "the agent tile's switch",
      /\bAgentTileSwitch\b/,
      `${V}/agent-tile-parts.tsx`,
      ["src/features/shell/components/cell-tab-parts.tsx"],
    ],
  ])("%s", (_part, pattern, home, callers) => {
    expect(usersOf(pattern, home)).toEqual(callers);
  });

  it("no switch asks for a Party badge: the room's count is on the workspace header", () => {
    expect(usersOf(/^\s*party(=\{true\})?\s*$/m, "")).toEqual([]);
  });

  it("the rooms show only for a chat whose view a tile sets, and only the agent tile body sets it", () => {
    expect(usersOf(/\bchatShown=\{/, "")).toEqual([`${V}/agent-tile-body.tsx`]);
    expect(usersOf(/\brooms=\{/, "")).toEqual(["src/features/inbox/components/inbox-split.tsx"]);
    const split = FILES.find((f) => f.file === "src/features/inbox/components/inbox-split.tsx")!;
    expect(split.text).toMatch(/rooms=\{shownView !== undefined\}/);
  });

  it("only a tile's terminal tab marks its first new line: no strip pane watches for it", () => {
    expect(usersOf(/\bfirstNewLine:/, "")).toEqual([
      "src/features/viewer/components/workspace-terminal-panels.tsx",
    ]);
    const panels = FILES.find(
      (f) => f.file === "src/features/viewer/components/workspace-terminal-panels.tsx",
    )!;
    expect(panels.text.match(/\bfirstNewLine:[^\n]*/g)).toEqual([
      "firstNewLine: chatShown !== undefined,",
    ]);
    expect(
      usersOf(
        /\buseFirstNewLineReporter\([^)]*,/,
        "src/features/viewer/stores/held-output-store.ts",
      ),
    ).toEqual([`${V}/remote-terminal-pane.tsx`, `${V}/shell-terminal-panel.tsx`]);
  });

  it("the agent tile body mounts only through the tile body kinds, under the tile host", () => {
    // The problem gate wraps the body, so the body's one caller is the gate and the gate's
    // one caller is the tile body kinds.
    expect(usersOf(/\bAgentTileBody\b/, `${V}/agent-tile-body.tsx`)).toEqual([
      `${V}/agent-problem-gate.tsx`,
    ]);
    expect(usersOf(/\bAgentProblemGate\b/, `${V}/agent-problem-gate.tsx`)).toEqual([
      "src/features/shell/components/tile-body-kinds.tsx",
    ]);
  });
});
