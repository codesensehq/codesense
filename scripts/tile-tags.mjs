// SPDX-License-Identifier: MIT
// Every tile spec runs on both engines and carries exactly one gate tag, checked over the full
// list rather than a grep run, which never sees an untagged or @nightly spec:
//   pnpm exec playwright test -c playwright.mock.config.ts --list --reporter=json \
//     --project=tiles-webkit --project=tiles-chromium > list.json
//   node scripts/tile-tags.mjs list.json
// @p0 blocks merge, @p1 blocks a release (tiles-release.yml), @nightly runs in nightly.yml.
// A spec file that draws a terminal also imports its `test` from the shared renderer fixture.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reportSpecs } from "./lib/playwright-report.mjs";

export const GATE_TAGS = ["@p0", "@p1", "@nightly"];
export const ENGINES = ["tiles-chromium", "tiles-webkit"];

// Each spec by its full title (file, describe blocks, title), with its tags and the projects that
// list it. Playwright reports a spec once per project, tags from the title and from `tag` alike.
function listedSpecs(report) {
  const specs = new Map();
  for (const { title, spec } of reportSpecs(report)) {
    const entry = specs.get(title) ?? { tags: new Set(), projects: new Set() };
    // The JSON reporter writes a tag without its @ (`p0` for `@p0`).
    for (const tag of spec.tags ?? []) entry.tags.add(tag.startsWith("@") ? tag : `@${tag}`);
    for (const run of spec.tests ?? []) entry.projects.add(run.projectName);
    specs.set(title, entry);
  }
  return specs;
}

// A spec that draws a terminal (an .xterm, openTerminalInTile, or a saved layout's demo-shell
// leaf), and the import of `test` that sets its renderer
// (tests/e2e-mock/tiles/fixtures/terminal-renderer.ts). Importing only its helpers isn't enough.
const DRAWS_TERMINAL = /\.xterm\b|\bopenTerminalInTile\b|\bdemo-shell\b/;
const IMPORTS_RENDERER =
  /\bimport\s*\{[^}]*\btest\b[^}]*\}\s*from\s*["']\.\/fixtures\/terminal-renderer["']/;

// A listed spec file's source, by its path in the report (relative to the config's test dir).
const readFromRoot = (report) => (file) =>
  fs.readFileSync(path.resolve(report.config?.rootDir ?? ".", file), "utf8");

export function rendererFixtureErrors(report, readSpec = readFromRoot(report)) {
  const errors = [];
  for (const suite of report.suites ?? []) {
    const file = suite.file ?? suite.title;
    let source;
    try {
      source = readSpec(file);
    } catch (error) {
      errors.push(`${file}: could not read it: ${error.message}`);
      continue;
    }
    if (DRAWS_TERMINAL.test(source) && !IMPORTS_RENDERER.test(source))
      errors.push(
        `${file}: draws a terminal (.xterm, openTerminalInTile or a demo-shell leaf) but does not import test from ./fixtures/terminal-renderer, which sets the tile specs' renderer`,
      );
  }
  return errors;
}

export function tileTagErrors(report, readSpec = readFromRoot(report)) {
  const errors = (report.errors ?? []).map(
    (error) => `could not list the tile specs: ${String(error.message ?? error).split("\n")[0]}`,
  );
  errors.push(...rendererFixtureErrors(report, readSpec));
  for (const [key, { tags, projects }] of listedSpecs(report)) {
    const gates = GATE_TAGS.filter((tag) => tags.has(tag));
    if (gates.length !== 1)
      errors.push(
        `${key}: needs exactly one gate tag (${GATE_TAGS.join(", ")}); has ${gates.join(", ") || "none"}`,
      );
    const listed = [...projects].sort();
    if (JSON.stringify(listed) !== JSON.stringify(ENGINES))
      errors.push(
        `${key}: listed for ${listed.join(", ")}${listed.length === 1 ? " only" : ""}; must run on both ${ENGINES.join(" and ")}`,
      );
  }
  return errors;
}

// A realpath guard keeps imports inert, including when /tmp is a symlink on macOS.
if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    if (process.argv.length !== 3) throw new Error("usage: node scripts/tile-tags.mjs <list.json>");
    const report = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    const errors = tileTagErrors(report);
    for (const error of errors) console.error(error);
    if (!errors.length) {
      const count = listedSpecs(report).size;
      console.log(
        count
          ? `tile-tags: ${count} spec${count === 1 ? "" : "s"} on both engines, each with one gate tag`
          : "tile-tags: no tile specs yet",
      );
    }
    process.exitCode = errors.length ? 1 : 0;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
