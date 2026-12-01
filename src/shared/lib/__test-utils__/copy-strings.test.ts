// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, relative, sep } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  copyStrings,
  filesDropped,
  filesMentioning,
  keptByNeedle,
  sourceFiles,
} from "./copy-strings";

const starter = (text: string) => /starter/i.test(text);

describe("filesMentioning keeps every file that could hold a hit", () => {
  let dir: string;
  const names = (paths: string[]) =>
    paths.map((path) => relative(dir, path).split(sep).join("/")).sort();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "copy-strings-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true });
  });

  it("keeps a file holding the word, drops one without it, and reads each kept file", () => {
    writeFileSync(join(dir, "hit.ts"), 'export const a = "Set as starter page";');
    writeFileSync(join(dir, "miss.ts"), 'export const a = "Set as landing page";');
    const kept = filesMentioning(dir, starter);
    expect(names(kept.map(({ path }) => path))).toEqual(["hit.ts"]);
    expect(kept[0].text).toBe('export const a = "Set as starter page";');
    expect(names(filesDropped(dir, starter))).toEqual(["miss.ts"]);
  });

  it.each([
    ["a \\u escape", String.raw`"st\u0061rter page"`],
    ["a \\x escape", String.raw`"st\x61rter page"`],
    ["a \\u{} escape", String.raw`"st\u{61}rter page"`],
    ["an octal escape", String.raw`"\163tarter page"`],
    ["an identity escape", String.raw`"st\arter page"`],
    ["a line continuation in a string", '"st\\\narter page"'],
    ["a line continuation in a template", "`st\\\r\narter page`"],
  ])("keeps a file whose copy spells the word with %s", (_, literal) => {
    const source = `export const a = ${literal};`;
    expect(copyStrings("a.ts", source).map(({ text }) => text)).toEqual(["starter page"]);
    expect(starter(source)).toBe(false);
    expect(keptByNeedle(source, starter, "a.ts")).toBe(source);
  });

  it("drops a file whose escapes spell nothing the needle wants", () => {
    expect(keptByNeedle(String.raw`const a = "\u{110000}\x41\n\\";`, starter)).toBeUndefined();
  });

  it("skips the same directories as sourceFiles", () => {
    for (const name of ["mock", "fixtures", "__tests__", "lib"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "a.ts"), 'export const a = "starter";');
    }
    writeFileSync(join(dir, "a.test.ts"), 'export const a = "starter";');
    for (const skip of [undefined, [], ["lib"]]) {
      expect(names(filesMentioning(dir, starter, skip).map(({ path }) => path))).toEqual(
        names(sourceFiles(dir, skip)),
      );
    }
    expect(names(sourceFiles(dir))).toEqual(["lib/a.ts"]);
  });
});
