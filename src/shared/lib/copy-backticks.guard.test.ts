// SPDX-License-Identifier: MIT
/**
 * App copy never shows Markdown code ticks: a person reads `codex` with its backticks, which is
 * how a developer writes, not how the app talks. A command, a path or a field name is quoted
 * ("type: story") or put plainly. Markdown the app writes out, and messages to the authors of
 * pages and dashboards, keep their ticks: those readers expect code in Markdown form.
 *
 * Same scanner as the local-machine guard: the strings, template text and JSX text of every
 * non-test `.ts`/`.tsx` file under `src/`.
 */
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

import { copyStrings, filesMentioning } from "./__test-utils__/copy-strings";

const ROOT = resolve(__dirname, "../../..");
const TICKED = /`[^`\n]+`/;
// A file whose text could hold ticked copy: an escaped tick in a template, or a tick pair after a
// quote or a JSX tag's end.
const NEEDLE = (text: string) => text.includes("\\`") || /["'>][^"'\n<]*`[^`\n]*`/.test(text);

/** Copy that keeps its ticks on purpose, by file, each with its reason. */
const ALLOWED: ReadonlyArray<{ file: string; why: string }> = [
  {
    file: "src/features/workspace-chat/lib/export-transcript.ts",
    why: "writes a Markdown transcript",
  },
  { file: "src/features/inbox/fixtures.ts", why: "Markdown message bodies for the mock inbox" },
  {
    file: "src/features/dashboard/components/html-bridge.ts",
    why: "errors for a page's author, about the bridge's API",
  },
  {
    file: "src/features/shell/slots/slot-fallback-strip.tsx",
    why: "tells a page's author which bridge call to add",
  },
  {
    file: "src/features/dashboard/components/csquery/connectivity-view.tsx",
    why: "tells a dashboard's author which query field to add",
  },
];

function tickedCopy(path: string, text?: string): string[] {
  const file = relative(ROOT, path);
  if (file.includes("__test-utils__") || ALLOWED.some((a) => a.file === file)) return [];
  return copyStrings(path, text)
    .filter(({ text: copy }) => TICKED.test(copy))
    .map(({ line, text: copy }) => `${file}:${line}: ${copy.replace(/\s+/g, " ")}`);
}

describe("app copy shows no Markdown code ticks", () => {
  it("no copy outside the listed files holds a ticked span", () => {
    const hits = filesMentioning(join(ROOT, "src"), NEEDLE).flatMap(({ path, text }) =>
      tickedCopy(path, text),
    );
    expect(hits).toEqual([]);
  }, 15_000);

  it("catches a ticked span in a string, a template and JSX text, and not a plain quote", () => {
    const planted = [
      'const a = "Install `codex` first";',
      "const b = `Branch \\`${name}\\` exists`;",
      "const c = <p>Run `git status`</p>;",
    ];
    for (const source of planted) {
      expect(NEEDLE(source)).toBe(true);
      expect(tickedCopy(join(ROOT, "src/planted.tsx"), source)).toHaveLength(1);
    }
    expect(
      tickedCopy(join(ROOT, "src/planted.tsx"), 'const d = "Install \\"codex\\" first";'),
    ).toEqual([]);
  });
});
