// SPDX-License-Identifier: MIT
/**
 * The copy a source file shows: every string literal, template literal and JSX
 * text, never a comment. Shared by the guards that scan app copy under `src/`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import ts from "typescript";

const TEST_DIRS = ["__tests__", "mock", "fixtures"] as const;

/**
 * Every non-test `.ts`/`.tsx` file under `dir`, or every file of the kinds `kinds` matches.
 * Directories named in `skipDirs` are skipped anywhere in the tree; by default the test, mock and
 * fixture dirs. A guard that must reach those dirs passes its own list (often `[]`) and filters
 * the paths it means to leave out.
 */
export function sourceFiles(
  dir: string,
  skipDirs: readonly string[] = TEST_DIRS,
  kinds: RegExp = /\.tsx?$/,
): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return skipDirs.includes(name) ? [] : sourceFiles(path, skipDirs, kinds);
    }
    return kinds.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

const CONTROL: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };

/**
 * `text` with every backslash escape decoded as a string literal would cook it: `\u`, `\u{…}`,
 * `\x`, octal, control and identity escapes, and line continuations removed. A run of
 * backslashes pairs up from its first backslash in the file just as it does in the literal, so
 * each literal's cooked value is a substring of the result. Cooking can also remove a match
 * (raw `mac\x41` holds the word "mac", cooked `macA` doesn't), and TypeScript never cooks JSX
 * text or attributes, so a needle is tried on the raw text as well, never on this alone.
 */
function cooked(text: string): string {
  return text.replace(
    /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[0-3][0-7]{0,2}|[4-7][0-7]?|\r\n|[\s\S])/g,
    (_, escape: string) => {
      if (/^u\{/.test(escape)) {
        const point = parseInt(escape.slice(2, -1), 16);
        return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
      }
      if (/^[ux][0-9a-fA-F]/.test(escape))
        return String.fromCharCode(parseInt(escape.slice(1), 16));
      if (/^[0-7]/.test(escape)) return String.fromCharCode(parseInt(escape, 8));
      if (/^(\r\n|[\n\r\u2028\u2029])$/.test(escape)) return "";
      return CONTROL[escape] ?? escape;
    },
  );
}

/**
 * `sourceFiles(dir, skipDirs)` split by `needle`, each file read once: `kept` could hold a hit,
 * `dropped` can't. Both exports below take their side of this one split.
 */
function partition(
  dir: string,
  needle: (text: string) => boolean,
  skipDirs: readonly string[],
): { kept: Array<{ path: string; text: string }>; dropped: string[] } {
  const kept: Array<{ path: string; text: string }> = [];
  const dropped: string[] = [];
  for (const path of sourceFiles(dir, skipDirs)) {
    const text = readFileSync(path, "utf8");
    if (mentions(text, needle)) kept.push({ path, text });
    else dropped.push(path);
  }
  return { kept, dropped };
}

/**
 * The files `sourceFiles(dir, skipDirs)` lists that could hold a guard's hit, each read once.
 * `needle` must be a necessary condition: true of any text holding a hit. It is tried on the raw
 * text and on the text with escapes cooked, so an escaped or line-continued word still counts.
 * Parsing only what it keeps is what keeps a full-`src/` guard cheap under load.
 */
export function filesMentioning(
  dir: string,
  needle: (text: string) => boolean,
  skipDirs: readonly string[] = TEST_DIRS,
): Array<{ path: string; text: string }> {
  return partition(dir, needle, skipDirs).kept;
}

/**
 * The files `filesMentioning` leaves out. A guard's agreement check full-parses them to show
 * its needle drops nothing the full scan would flag.
 */
export function filesDropped(
  dir: string,
  needle: (text: string) => boolean,
  skipDirs: readonly string[] = TEST_DIRS,
): string[] {
  return partition(dir, needle, skipDirs).dropped;
}

/** `text` if `filesMentioning` keeps a file holding it, else `undefined`. For planted fixtures. */
export function keptByNeedle(
  text: string,
  needle: (text: string) => boolean,
  name = "planted.tsx",
): string | undefined {
  const dir = mkdtempSync(join(tmpdir(), "needle-"));
  try {
    writeFileSync(join(dir, name), text);
    return filesMentioning(dir, needle, [])[0]?.text;
  } finally {
    rmSync(dir, { recursive: true });
  }
}

function mentions(text: string, needle: (text: string) => boolean): boolean {
  return needle(text) || (text.includes("\\") && needle(cooked(text)));
}

/**
 * The top-level alternatives of `pattern`'s source, split at each `|` outside a group, a class
 * or an escape. A guard checks that its needle passes a sample of each, so widening a ban
 * without its needle fails in CI.
 */
export function alternatives(pattern: RegExp): string[] {
  const source = pattern.source;
  const found: string[] = [];
  let depth = 0;
  let inClass = false;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") i++;
    else if (inClass) inClass = char !== "]";
    else if (char === "[") inClass = true;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "|" && depth === 0) {
      found.push(source.slice(start, i));
      start = i + 1;
    }
  }
  return [...found, source.slice(start)];
}

/**
 * The strings in the file at `path` with their line numbers. A template's text
 * parts are joined by a space. `text` stands in for the file's contents.
 */
export function copyStrings(
  path: string,
  text: string = readFileSync(path, "utf8"),
): Array<{ line: number; text: string }> {
  // No parent links: the walk never reads them, and skipping them cuts the parse.
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    false,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Array<{ line: number; text: string }> = [];
  const visit = (node: ts.Node) => {
    let copy: string | null = null;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isJsxText(node)
    ) {
      copy = node.text;
    } else if (ts.isTemplateExpression(node)) {
      copy = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" ");
    }
    if (copy !== null) {
      found.push({
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        text: copy,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
