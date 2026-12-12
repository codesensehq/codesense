// SPDX-License-Identifier: MIT
// node --test scripts/fetch-cef.node-test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(root, "scripts/fetch-cef.sh");
const name = "cef_binary_9.9.9+gabc+chromium-1.2.3_macosarm64_minimal";
const asset = `${name}.tar.bz2`;
const framework = "Chromium Embedded Framework.framework";

// A minimal-build archive laid out as CEF's is, its pin, and a run of the script from a scratch
// directory.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-cef-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const top = path.join(dir, "src", name);
  for (const sub of [`Release/${framework}`, "cmake", "include", "libcef_dll", "Resources", "tests"]) {
    fs.mkdirSync(path.join(top, sub), { recursive: true });
  }
  fs.writeFileSync(path.join(top, "Release", framework, "Chromium Embedded Framework"), "engine\n");
  fs.writeFileSync(path.join(top, "CMakeLists.txt"), "project(cef)\n");
  fs.writeFileSync(path.join(top, "CREDITS.html"), "credits\n");
  const archive = path.join(dir, asset);
  execFileSync("tar", ["-cjf", archive, "-C", path.join(dir, "src"), name]);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  const pin = (hash = sha256) => {
    const file = path.join(dir, "cef.pin");
    fs.writeFileSync(
      file,
      `version=9.9.9\nasset=${asset}\nplatform=macos-arm64\nsha256=${hash}\nurl=https://example.invalid/${asset}\n`,
    );
    return file;
  };
  const dest = path.join(dir, "out/cef");
  const store = path.join(dir, "store");
  const run = (...args) =>
    spawnSync("bash", [script, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, CODESENSE_CEF_STORE: store },
    });
  return { dir, archive, sha256, pin, dest, store, run };
}

test("an install lays out what cef-dll-sys builds against, named and stamped, in the store", (t) => {
  const f = fixture(t);
  const run = f.run(f.pin(), f.dest, "--from", f.archive);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readlinkSync(f.dest), path.join(f.store, f.sha256));
  assert.deepEqual(fs.readdirSync(f.dest).sort(), [
    ".pin-sha256",
    "CMakeLists.txt",
    "CREDITS.html",
    framework,
    "archive.json",
    "cmake",
    "include",
    "libcef_dll",
  ]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dest, "archive.json"), "utf8")).name, asset);
  assert.equal(fs.readFileSync(path.join(f.dest, ".pin-sha256"), "utf8").trim(), f.sha256);
});

test("another worktree links the stored engine without fetching it again", (t) => {
  const f = fixture(t);
  assert.equal(f.run(f.pin(), f.dest, "--from", f.archive).status, 0);
  const other = path.join(f.dir, "other/cef");
  const run = f.run(f.pin(), other, "--from", "/nonexistent");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readlinkSync(other), path.join(f.store, f.sha256));
});

test("an archive that doesn't match its pin is refused and the installed engine is kept", (t) => {
  const f = fixture(t);
  assert.equal(f.run(f.pin(), f.dest, "--from", f.archive).status, 0);
  const run = f.run(f.pin("0".repeat(64)), f.dest, "--from", f.archive);
  // The stamp names another pin, so the archive is checked, and refused.
  assert.equal(run.status, 1);
  assert.match(run.stderr, /pins 0{64}/);
  assert.equal(fs.readFileSync(path.join(f.dest, ".pin-sha256"), "utf8").trim(), f.sha256);
});

test("an engine stamped with this pin is kept, and one stamped with another is replaced", (t) => {
  const f = fixture(t);
  assert.equal(f.run(f.pin(), f.dest, "--from", f.archive).status, 0);
  // Kept: no archive is read at all.
  const kept = f.run(f.pin(), f.dest, "--from", "/nonexistent");
  assert.equal(kept.status, 0, kept.stderr);
  // A directory from another pin (or from before the store) is replaced by the link.
  fs.rmSync(f.dest);
  fs.mkdirSync(f.dest);
  fs.writeFileSync(path.join(f.dest, ".pin-sha256"), "another\n");
  const replaced = f.run(f.pin(), f.dest, "--if-missing", "--from", f.archive);
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(fs.readlinkSync(f.dest), path.join(f.store, f.sha256));
  assert.ok(!fs.existsSync(`${f.dest}.old`));
});

test("--dry-run prints the pinned URL", (t) => {
  const f = fixture(t);
  const run = f.run(f.pin(), f.dest, "--dry-run");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, `https://example.invalid/${asset}\n`);
});
