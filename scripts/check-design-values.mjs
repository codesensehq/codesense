// SPDX-License-Identifier: MIT
/**
 * The design-value ratchet: a hard-coded font size (`text-[11.5px]`) or corner radius
 * (`rounded-[5px]`) in app code may only become rarer. The type scale and radius scale are
 * theme tokens (`text-2xs`…, `rounded-sm`…); each file's count of every one-off value is kept in
 * `scripts/design-values.allow.json`, and a count above it fails. Lower a count when a value
 * moves onto a token; `--update` rewrites the baseline from the tree (counts that rose stay
 * failing until fixed). Same shape as `check-hardcoded-colors.mjs`.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ALLOW = "scripts/design-values.allow.json";
const VALUE =
  /(?<![\w-])(?:text-\[\d+(?:\.\d+)?(?:px|rem|em)\]|rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-\[[^\]\s]+\])(?![\w-])/g;

/** Each one-off font size and radius in `source`, with how often it appears. */
export function valueCounts(source) {
  const counts = {};
  for (const m of source.matchAll(VALUE)) counts[m[0]] = (counts[m[0]] ?? 0) + 1;
  return counts;
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]))
    .filter(
      (p) => /\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.|\/__tests__\/|\/__fixtures__\//.test(p),
    );
}

/** Every file's counts under `root/src`, by repo-relative path. */
export function treeCounts(root = process.cwd()) {
  const tree = {};
  for (const path of files(resolve(root, "src"))) {
    const counts = valueCounts(readFileSync(path, "utf8"));
    if (Object.keys(counts).length) tree[relative(root, path)] = counts;
  }
  return tree;
}

/** What rose above the baseline: empty when the tree holds. */
export function check(root = process.cwd()) {
  const allow = JSON.parse(readFileSync(resolve(root, ALLOW), "utf8"));
  const errors = [];
  for (const [name, counts] of Object.entries(treeCounts(root)))
    for (const [value, count] of Object.entries(counts)) {
      const baseline = allow[name]?.[value] ?? 0;
      if (count > baseline)
        errors.push(
          `${name}: ${value}: ${baseline} → ${count}; counts may only go down. Use a type or radius token.`,
        );
    }
  return errors;
}

/** The baseline lowered to the tree: what fell drops, nothing rises. */
export function lowered(root = process.cwd()) {
  const allow = JSON.parse(readFileSync(resolve(root, ALLOW), "utf8"));
  const next = {};
  for (const [name, counts] of Object.entries(treeCounts(root)))
    for (const [value, count] of Object.entries(counts)) {
      const kept = Math.min(count, allow[name]?.[value] ?? 0);
      if (kept) (next[name] ??= {})[value] = kept;
    }
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--update")) {
    writeFileSync(resolve(process.cwd(), ALLOW), `${JSON.stringify(lowered(), null, 2)}\n`);
  }
  const errors = check();
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("Design-value ratchet passed (no counts increased).");
}
