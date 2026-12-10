// SPDX-License-Identifier: MIT
// Bundles the tile driver (src/features/dashboard/lib/tile-driver/) into one script the host
// injects into app and HTML tile frames: src-tauri/src/http/routes/dashboard_kit/tile-driver.min.js,
// served as /kit/v1/tile-driver.js. It includes dom-accessibility-api (MIT), recorded in
// release/third-party.vendored.json. --check rebuilds in memory and fails when the committed
// bundle differs.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "src/features/dashboard/lib/tile-driver/bundle.ts");
const out = resolve(root, "src-tauri/src/http/routes/dashboard_kit/tile-driver.min.js");
const version = JSON.parse(
  readFileSync(resolve(root, "node_modules/dom-accessibility-api/package.json"), "utf8"),
).version;
const stamp = `/* CodeSense tile driver | dom-accessibility-api ${version} (MIT) */\n`;

const result = await build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: "iife",
  target: "es2020",
  minify: true,
  legalComments: "none",
  logLevel: "warning",
});
const code = stamp + result.outputFiles[0].text;
if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(code))
  throw new Error("The tile driver violates the frame CSP");

if (process.argv.includes("--check")) {
  if (!existsSync(out) || readFileSync(out, "utf8") !== code)
    throw new Error("tile-driver.min.js is stale; run pnpm build:tile-driver");
  console.log("Tile driver bundle current");
} else {
  writeFileSync(out, code);
  console.log(`Tile driver: ${code.length} bytes, ${gzipSync(code).length} gzipped`);
}
