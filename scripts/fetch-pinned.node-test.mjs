// SPDX-License-Identifier: MIT
// node --test scripts/fetch-pinned.node-test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(root, "scripts/fetch-pinned.sh");
const binary = "#!/bin/sh\necho pinned-tool 1.0.0\n";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-pinned-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const pin = (fields) => {
    const file = path.join(dir, "tool.pin");
    const lines = Object.entries({
      version: "1.0.0",
      platform: "linux-x86_64",
      repo: "starship/starship",
      tag: "v1.0.0",
      ...fields,
    })
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${value}\n`);
    fs.writeFileSync(file, lines.join(""));
    return file;
  };
  // Runs from the fixture directory, never the repository root.
  const run = (...args) => spawnSync("bash", [script, ...args], { cwd: dir, encoding: "utf8" });
  const dest = path.join(dir, "out/tool");
  return { dir, sha256, pin, run, dest };
}

// A directory holding the tool as `name`, packed by `pack` into `asset`.
function packed(f, asset, name, pack) {
  const src = path.join(f.dir, "src");
  fs.mkdirSync(path.join(src, path.dirname(name)), { recursive: true });
  fs.writeFileSync(path.join(src, name), binary, { mode: 0o644 });
  fs.writeFileSync(path.join(src, "README.md"), "not the tool\n");
  const file = path.join(f.dir, asset);
  pack(src, file);
  return file;
}
const tarGz = (src, file) => execFileSync("tar", ["-czf", file, "-C", src, ...fs.readdirSync(src)]);
const zip = (src, file) => execFileSync("zip", ["-qry", file, "."], { cwd: src });

const stampOf = (f) => path.join(path.dirname(f.dest), `.${path.basename(f.dest)}.pin-sha256`);

// An archive pin's install leaves its member and a stamp holding the pin's sha256 (`stamp`); a
// raw pin's leaves only the binary. Neither leaves a temp file.
function assertInstalled(f, run, stamp) {
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(f.dest, "utf8"), binary);
  assert.equal(fs.statSync(f.dest).mode & 0o777, 0o755);
  assert.equal(execFileSync(f.dest, { encoding: "utf8" }), "pinned-tool 1.0.0\n");
  const name = path.basename(f.dest);
  assert.deepEqual(
    fs.readdirSync(path.dirname(f.dest)).sort(),
    stamp === undefined ? [name] : [`.${name}.pin-sha256`, name],
  );
  if (stamp !== undefined) assert.equal(fs.readFileSync(stampOf(f), "utf8"), `${stamp}\n`);
}

test("a raw binary from the git-ai repository installs as is", (t) => {
  const f = fixture(t);
  const file = path.join(f.dir, "tool-macos");
  fs.writeFileSync(file, binary);
  const gitAi = fs.readFileSync(path.join(root, "src-tauri/pins/git-ai-macos-arm64.pin"), "utf8");
  const pin = f.pin({
    asset: "tool-macos",
    platform: "macos-arm64",
    repo: gitAi.match(/^repo=(.*)$/m)[1],
    sha256: f.sha256(file),
  });
  assertInstalled(f, f.run(pin, f.dest, "--from", file));
});

test("a tar.gz installs only its member", (t) => {
  const f = fixture(t);
  const file = packed(f, "tool.tar.gz", "tool", tarGz);
  const pin = f.pin({
    asset: "tool.tar.gz",
    sha256: f.sha256(file),
    archive: "tar.gz",
    member: "tool",
  });
  assertInstalled(f, f.run(pin, f.dest, "--from", file), f.sha256(file));
});

test("a zip installs only its member, from a subdirectory too", (t) => {
  const f = fixture(t);
  const file = packed(f, "tool.zip", "bin/tool.exe", zip);
  const pin = f.pin({
    asset: "tool.zip",
    platform: "windows-x86_64",
    sha256: f.sha256(file),
    archive: "zip",
    member: "bin/tool.exe",
  });
  assertInstalled(f, f.run(pin, f.dest, "--from", file), f.sha256(file));
});

test("a wrong checksum is refused and nothing is installed", (t) => {
  const f = fixture(t);
  const file = path.join(f.dir, "tool-linux");
  fs.writeFileSync(file, binary);
  const pin = f.pin({ asset: "tool-linux", sha256: "0".repeat(64) });
  for (const flags of [[], ["--if-missing"]]) {
    const run = f.run(pin, f.dest, ...flags, "--from", file);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /SHA-256 mismatch/);
    // Fetching again would not help, so the precheck's hint is left out.
    assert.doesNotMatch(run.stderr, /fetch-bundled/);
    assert.equal(fs.existsSync(path.dirname(f.dest)), false);
  }
});

test("--if-missing refuses a destination that is not a regular file", (t) => {
  const f = fixture(t);
  const file = path.join(f.dir, "tool-linux");
  fs.writeFileSync(file, binary);
  const pin = f.pin({ asset: "tool-linux", sha256: f.sha256(file) });
  fs.mkdirSync(f.dest, { recursive: true });
  fs.symlinkSync(path.join(f.dir, "absent"), path.join(f.dir, "dangling"));
  for (const dest of [f.dest, path.join(f.dir, "dangling")]) {
    const run = f.run(pin, dest, "--if-missing", "--from", file);
    assert.equal(run.status, 1, dest);
    assert.equal(run.stderr, `${path.basename(dest)} at ${dest} is not a regular file\n`);
  }
  assert.deepEqual(fs.readdirSync(f.dest), []);
});

test(
  "--if-missing stops when the present binary cannot be hashed",
  { skip: process.getuid?.() === 0 },
  (t) => {
    const f = fixture(t);
    const pin = f.pin({ asset: "tool-linux", sha256: "0".repeat(64) });
    fs.mkdirSync(path.dirname(f.dest));
    fs.writeFileSync(f.dest, binary, { mode: 0o000 });
    const run = f.run(pin, f.dest, "--if-missing", "--from", path.join(f.dir, "absent"));
    assert.equal(run.status, 1);
    assert.doesNotMatch(run.stderr, /warning:/);
  },
);

test("--if-missing fetches a missing binary and keeps one that matches its pin", (t) => {
  const f = fixture(t);
  const file = path.join(f.dir, "tool-linux");
  fs.writeFileSync(file, binary);
  const pin = f.pin({ asset: "tool-linux", sha256: f.sha256(file) });
  assertInstalled(f, f.run(pin, f.dest, "--if-missing", "--from", file));
  // Present and matching: nothing is fetched (the --from file is gone) and the file is untouched.
  const before = fs.statSync(f.dest);
  fs.rmSync(file);
  for (const args of [
    ["--if-missing", "--from", file],
    ["--from", file, "--if-missing"],
  ]) {
    const run = f.run(pin, f.dest, ...args);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "");
    assert.equal(run.stderr, "");
  }
  const after = fs.statSync(f.dest);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test("--if-missing warns about a binary that does not match its pin and keeps it", (t) => {
  const f = fixture(t);
  const file = path.join(f.dir, "tool-linux");
  fs.writeFileSync(file, binary);
  const expected = f.sha256(file);
  const pin = f.pin({ asset: "tool-linux", sha256: expected });
  fs.mkdirSync(path.dirname(f.dest));
  fs.writeFileSync(f.dest, "a local build\n", { mode: 0o755 });
  const actual = f.sha256(f.dest);
  // A local build, or one from before a pin bump: the build goes on with it, and is told how to
  // replace it.
  fs.rmSync(file);
  const run = f.run(pin, f.dest, "--if-missing", "--from", file);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(
    run.stderr,
    `warning: tool at ${f.dest} does not match its pin (SHA-256 expected ${expected}, got ${actual}); ` +
      "building with it anyway. Run scripts/fetch-bundled.sh to replace it with the pinned one.\n",
  );
  assert.equal(fs.readFileSync(f.dest, "utf8"), "a local build\n");
  // Without the flag the fetch replaces it, as before.
  fs.writeFileSync(file, binary);
  assertInstalled(f, f.run(pin, f.dest, "--from", file));
});

// A tar.gz pin of the tool, and a present member that isn't it (an older starship, say) with the
// given stamp, or none.
function staleMember(f, stamp) {
  const file = packed(f, "tool.tar.gz", "tool", tarGz);
  const sha256 = f.sha256(file);
  const pin = f.pin({ asset: "tool.tar.gz", sha256, archive: "tar.gz", member: "tool" });
  fs.mkdirSync(path.dirname(f.dest));
  fs.writeFileSync(f.dest, "an older build\n", { mode: 0o755 });
  if (stamp !== undefined) fs.writeFileSync(stampOf(f), `${stamp}\n`);
  return { file, sha256, pin };
}
const noStamp = "it has no pin stamp";
const otherStamp = "its pin stamp names another SHA-256";

test("--if-missing keeps an archive member whose pin stamp matches, and fetches nothing", (t) => {
  const f = fixture(t);
  const file = packed(f, "tool.tar.gz", "tool", tarGz);
  const sha256 = f.sha256(file);
  const pin = f.pin({ asset: "tool.tar.gz", sha256, archive: "tar.gz", member: "tool" });
  assertInstalled(f, f.run(pin, f.dest, "--if-missing", "--from", file), sha256);
  const before = fs.statSync(f.dest);
  fs.rmSync(file);
  const run = f.run(pin, f.dest, "--if-missing", "--from", file);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout + run.stderr, "");
  assert.equal(fs.statSync(f.dest).ino, before.ino);
  assertInstalled(f, run, sha256);
});

test("--if-missing fetches an archive member again when its pin stamp is missing or another pin's", (t) => {
  // A missing stamp is also what a crash between the member's rename and the stamp's leaves.
  for (const [stamp, reason] of [
    [undefined, noStamp],
    ["0".repeat(64), otherStamp],
  ]) {
    const f = fixture(t);
    const { file, sha256, pin } = staleMember(f, stamp);
    const run = f.run(pin, f.dest, "--if-missing", "--from", file);
    assertInstalled(f, run, sha256);
    assert.equal(
      run.stdout,
      `Replaced tool at ${f.dest} (${reason}, pin ${pin} 1.0.0)\nBundled tool 1.0.0 verified at ${f.dest}\n`,
    );
    assert.equal(run.stderr, "");
  }
});

// Runs the script with an offline curl first on PATH and short retry pauses, so a download fails
// as it does with no network. Returns the run and how many times curl was called.
function runOffline(f, ...args) {
  const bin = path.join(f.dir, "bin");
  const calls = path.join(f.dir, "curl-calls");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho curl >>"${calls}"\nexit 6\n`, {
    mode: 0o755,
  });
  fs.rmSync(calls, { force: true });
  const {
    DOWNLOAD_RETRY_BUDGET: _budget,
    DOWNLOAD_DEADLINE: _deadline,
    DOWNLOAD_RETRY_DELAYS: _delays,
    ...base
  } = process.env;
  const run = spawnSync("bash", [script, ...args], {
    cwd: f.dir,
    encoding: "utf8",
    env: { ...base, PATH: `${bin}:${process.env.PATH}`, DOWNLOAD_RETRY_DELAYS: "0 0" },
  });
  const attempts = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").length - 1 : 0;
  return { run, attempts };
}

test("--if-missing keeps an unstamped archive member, warning, after one failed attempt to fetch it again", (t) => {
  // Every member installed before stamps has none: offline, each build tries once, not for the
  // whole retry budget, and builds with what it has.
  const f = fixture(t);
  const { pin } = staleMember(f, undefined);
  const { run, attempts } = runOffline(f, pin, f.dest, "--if-missing");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(attempts, 1);
  assert.equal(run.stdout, "");
  assert.doesNotMatch(run.stderr, /retrying/);
  assert.ok(
    run.stderr.endsWith(
      `warning: tool at ${f.dest} may be stale (${noStamp}, pin ${pin} 1.0.0) and fetching it ` +
        "again failed; building with it anyway. Run scripts/fetch-bundled.sh once the download can succeed.\n",
    ),
    run.stderr,
  );
  assert.equal(fs.readFileSync(f.dest, "utf8"), "an older build\n");
  assert.deepEqual(fs.readdirSync(path.dirname(f.dest)), ["tool"]);
});

test("--if-missing stops, after its retries, when an archive member stamped for another pin can't be fetched again", (t) => {
  const f = fixture(t);
  const oldStamp = "0".repeat(64);
  const { pin } = staleMember(f, oldStamp);
  const { run, attempts } = runOffline(f, pin, f.dest, "--if-missing");
  assert.equal(run.status, 1);
  assert.equal(attempts, 3);
  assert.equal(run.stdout, "");
  assert.ok(
    run.stderr.endsWith(
      `tool at ${f.dest} is stale (${otherStamp}, pin ${pin} 1.0.0) and fetching the pinned one ` +
        "failed. Run scripts/fetch-bundled.sh once the download can succeed.\n",
    ),
    run.stderr,
  );
  assert.doesNotMatch(run.stderr, /warning:/);
  assert.equal(fs.readFileSync(f.dest, "utf8"), "an older build\n");
  assert.equal(fs.readFileSync(stampOf(f), "utf8"), `${oldStamp}\n`);
  assert.deepEqual(fs.readdirSync(path.dirname(f.dest)).sort(), [".tool.pin-sha256", "tool"]);
});

test("--if-missing leaves a stale archive member and its stamp alone when the new one fails its checks", (t) => {
  const oldStamp = "0".repeat(64);
  const untouched = (f) => {
    assert.equal(fs.readFileSync(f.dest, "utf8"), "an older build\n");
    assert.equal(fs.readFileSync(stampOf(f), "utf8"), `${oldStamp}\n`);
    assert.deepEqual(fs.readdirSync(path.dirname(f.dest)).sort(), [".tool.pin-sha256", "tool"]);
  };
  // The download doesn't match the pin.
  const f = fixture(t);
  const { file } = staleMember(f, oldStamp);
  const wrong = f.pin({
    asset: "tool.tar.gz",
    sha256: "1".repeat(64),
    archive: "tar.gz",
    member: "tool",
  });
  const run = f.run(wrong, f.dest, "--if-missing", "--from", file);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /SHA-256 mismatch/);
  assert.doesNotMatch(run.stderr, /warning:/);
  untouched(f);
  // It matches, but its member is a directory.
  const g = fixture(t);
  staleMember(g, oldStamp);
  const src = path.join(g.dir, "bad");
  fs.mkdirSync(path.join(src, "tool"), { recursive: true });
  const bad = path.join(g.dir, "bad.tar.gz");
  tarGz(src, bad);
  const pin = g.pin({
    asset: "tool.tar.gz",
    sha256: g.sha256(bad),
    archive: "tar.gz",
    member: "tool",
  });
  const badRun = g.run(pin, g.dest, "--if-missing", "--from", bad);
  assert.equal(badRun.status, 1);
  assert.match(badRun.stderr, /not a regular file/);
  untouched(g);
});

test("a raw pin writes no stamp, with or without --if-missing", (t) => {
  const f = fixture(t);
  const file = path.join(f.dir, "tool-linux");
  fs.writeFileSync(file, binary);
  const pin = f.pin({ asset: "tool-linux", sha256: f.sha256(file) });
  assertInstalled(f, f.run(pin, f.dest, "--from", file));
  fs.rmSync(path.dirname(f.dest), { recursive: true });
  assertInstalled(f, f.run(pin, f.dest, "--if-missing", "--from", file));
});

test("a member that is not a regular file is refused", (t) => {
  for (const [label, make] of [
    ["directory", (src) => fs.mkdirSync(path.join(src, "tool"))],
    ["symlink", (src) => fs.symlinkSync("/bin/sh", path.join(src, "tool"))],
  ]) {
    const f = fixture(t);
    const src = path.join(f.dir, "src");
    fs.mkdirSync(src);
    make(src);
    const file = path.join(f.dir, "tool.tar.gz");
    tarGz(src, file);
    const pin = f.pin({
      asset: "tool.tar.gz",
      sha256: f.sha256(file),
      archive: "tar.gz",
      member: "tool",
    });
    const run = f.run(pin, f.dest, "--from", file);
    assert.equal(run.status, 1, label);
    assert.match(run.stderr, /not a regular file/, label);
    assert.equal(fs.existsSync(f.dest), false, label);
  }
});

test("invalid pins are refused", (t) => {
  const sha256 = "a".repeat(64);
  const cases = [
    [{ archive: "tar.gz" }, /archive and member go together/],
    [{ member: "tool" }, /archive and member go together/],
    [{ archive: "rar", member: "tool" }, /unknown archive/],
    [{ archive: "zip", member: "../tool" }, /must be a relative path/],
    [{ archive: "zip", member: "/tool" }, /must be a relative path/],
    [{ archive: "zip", member: "to*l" }, /must be a relative path/],
    [{ extra: "1" }, /Unknown pin key in .*tool\.pin: extra/],
    [{ platform: "linux-riscv64" }, /unknown platform/],
    [{ repo: "someone/tool" }, /unknown repo/],
    [{ tag: "1.0.0" }, /tag must be v1\.0\.0/],
    [{ sha256: "A".repeat(64) }, /sha256 must be/],
    [{ sha256: "a".repeat(63) }, /sha256 must be/],
    [{ asset: undefined }, /version and asset are required/],
  ];
  for (const [fields, message] of cases) {
    const f = fixture(t);
    const file = path.join(f.dir, "tool");
    fs.writeFileSync(file, binary);
    const run = f.run(f.pin({ asset: "tool", sha256, ...fields }), f.dest, "--from", file);
    assert.equal(run.status, 1, JSON.stringify(fields));
    assert.match(run.stderr, message, JSON.stringify(fields));
    assert.equal(fs.existsSync(f.dest), false);
  }
});

test("every supported platform is accepted", (t) => {
  for (const platform of [
    "macos-arm64",
    "linux-x86_64",
    "linux-aarch64",
    "windows-x86_64",
    "windows-arm64",
  ]) {
    const f = fixture(t);
    const file = path.join(f.dir, "tool");
    fs.writeFileSync(file, binary);
    const pin = f.pin({ asset: "tool", platform, sha256: f.sha256(file) });
    assertInstalled(f, f.run(pin, f.dest, "--from", file));
  }
});

test("bad arguments print the usage", (t) => {
  const f = fixture(t);
  for (const args of [
    [],
    ["a.pin"],
    ["a.pin", "dest", "--from"],
    ["a.pin", "dest", "--force"],
    ["a.pin", "dest", "--if-missing", "--dry-run"],
    ["a.pin", "dest", "--dry-run", "--if-missing"],
    ["a.pin", "dest", "--if-missing", "--if-missing"],
    ["a.pin", "dest", "--from", "a", "--from", "b"],
    ["a.pin", "dest", "--if-missing", "--from"],
  ]) {
    const run = f.run(...args);
    assert.equal(run.status, 2, args.join(" "));
    assert.match(run.stderr, /^Usage: /);
  }
});

test("--dry-run prints the URL of every committed pin, given relative to the repository root", (t) => {
  const f = fixture(t);
  // The browser engine's pin is scripts/fetch-cef.sh's (fetch-cef.node-test.mjs).
  const pins = fs
    .readdirSync(path.join(root, "src-tauri/pins"))
    .filter((name) => !name.startsWith("cef-"))
    .map((name) => `src-tauri/pins/${name}`);
  for (const pin of pins) {
    const fields = Object.fromEntries(
      fs
        .readFileSync(path.join(root, pin), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
    const run = f.run(pin, "src-tauri/resources/fetched/unused", "--dry-run");
    assert.equal(run.status, 0, `${pin}: ${run.stderr}`);
    assert.equal(
      run.stdout,
      `https://github.com/${fields.repo}/releases/download/${fields.tag}/${fields.asset}\n`,
    );
  }
});

test("fetch-bundled maps each host to its pins", (t) => {
  const f = fixture(t);
  const bin = path.join(f.dir, "bin");
  fs.mkdirSync(bin);
  const host = (os, arch, ...flags) => {
    fs.writeFileSync(
      path.join(bin, "uname"),
      `#!/bin/sh\ncase "$1" in -s) echo ${os} ;; -m) echo ${arch} ;; esac\n`,
      { mode: 0o755 },
    );
    return spawnSync(
      "bash",
      [path.join(root, "scripts/fetch-git-ai.sh"), ...(flags.length ? flags : ["--dry-run"])],
      {
        cwd: f.dir,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      },
    );
  };
  const release = "https://github.com/starship/starship/releases/download/v1.24.2";
  // A git-ai URL from its pin, so the test names the git-ai repository nowhere but the pin.
  const gitAi = (platform, asset) => {
    const pin = fs.readFileSync(path.join(root, `src-tauri/pins/git-ai-${platform}.pin`), "utf8");
    const field = (key) => pin.match(new RegExp(`^${key}=(.*)$`, "m"))[1];
    assert.equal(field("asset"), asset);
    return `https://github.com/${field("repo")}/releases/download/${field("tag")}/${asset}`;
  };
  const macGitAi = gitAi("macos-arm64", "git-ai-macos-arm64");
  assert.match(macGitAi, /\/v1\.7\.5-cs\.7\//);
  const cef = fs
    .readFileSync(path.join(root, "src-tauri/pins/cef-macos-arm64.pin"), "utf8")
    .match(/^url=(.*)$/m)[1];
  // Each host prints exactly one URL per pinned binary, in order, so an extra pin fails here:
  // Apple silicon bundles git-ai and the browser engine; an Intel Mac git-ai; Linux git-ai and
  // starship.
  for (const [os, arch, urls] of [
    ["Darwin", "arm64", [macGitAi, cef]],
    ["Darwin", "x86_64", [macGitAi]],
    [
      "Linux",
      "x86_64",
      [
        gitAi("linux-x86_64", "git-ai-linux-x86_64"),
        `${release}/starship-x86_64-unknown-linux-musl.tar.gz`,
      ],
    ],
    [
      "Linux",
      "aarch64",
      [
        gitAi("linux-aarch64", "git-ai-linux-arm64"),
        `${release}/starship-aarch64-unknown-linux-musl.tar.gz`,
      ],
    ],
  ]) {
    const run = host(os, arch);
    assert.equal(run.status, 0, `${os} ${arch}: ${run.stderr}`);
    assert.equal(run.stdout, urls.map((url) => `${url}\n`).join(""));
  }
  // The pin and destination other scripts read from here, by binary, so the mapping lives in
  // one place and a host with several pins is never ambiguous.
  for (const [os, arch, name, unknowns, pin, dest] of [
    [
      "Darwin",
      "arm64",
      "git-ai",
      ["starship"],
      "src-tauri/pins/git-ai-macos-arm64.pin",
      "src-tauri/resources/git-ai",
    ],
    [
      "Darwin",
      "arm64",
      "cef",
      ["starship"],
      "src-tauri/pins/cef-macos-arm64.pin",
      "src-tauri/resources/fetched/cef",
    ],
    ...["x86_64", "aarch64"].flatMap((arch) => [
      [
        "Linux",
        arch,
        "git-ai",
        [],
        `src-tauri/pins/git-ai-linux-${arch}.pin`,
        "src-tauri/resources/git-ai",
      ],
      [
        "Linux",
        arch,
        "starship",
        [],
        `src-tauri/pins/starship-linux-${arch}.pin`,
        "src-tauri/resources/fetched/starship",
      ],
    ]),
  ]) {
    for (const [flag, expected] of [
      ["--print-pin", pin],
      ["--print-dest", dest],
    ]) {
      const run = host(os, arch, flag, name);
      assert.equal(run.status, 0, `${os} ${arch} ${flag} ${name}: ${run.stderr}`);
      assert.equal(run.stdout, `${expected}\n`);
      // A binary this host does not bundle is refused, not answered with another's pin.
      for (const unknown of [...unknowns, "no-such-tool"]) {
        const refused = host(os, arch, flag, unknown);
        assert.equal(refused.status, 1, `${os} ${arch} ${flag} ${unknown}`);
        assert.equal(refused.stdout, "");
        assert.equal(refused.stderr, `This host does not bundle ${unknown}: ${os} ${arch}\n`);
      }
    }
    assert.ok(fs.existsSync(path.join(root, pin)), pin);
  }
  for (const [os, arch] of [
    ["Linux", "riscv64"],
    ["FreeBSD", "amd64"],
  ]) {
    const run = host(os, arch);
    assert.equal(run.status, 1);
    assert.equal(run.stderr, `No pinned binaries for this host: ${os} ${arch}\n`);
    assert.equal(host(os, arch, "--print-pin", "starship").status, 1);
    // The build's precheck: a host with no pins has nothing to fetch, so it builds as before.
    const precheck = host(os, arch, "--if-missing");
    assert.equal(precheck.status, 0, precheck.stderr);
    assert.equal(precheck.stdout + precheck.stderr, "");
  }
  // A print flag needs exactly one name.
  for (const flags of [
    ["--print"],
    ["--print-pin"],
    ["--print-dest", "starship", "git-ai"],
    ["--if-missing", "--dry-run"],
    ["--if-missing", "--print-pin", "git-ai"],
    ["--print-dest", "git-ai", "--if-missing"],
  ]) {
    const bad = host("Linux", "x86_64", ...flags);
    assert.equal(bad.status, 2, flags.join(" "));
    assert.match(bad.stderr, /^Usage: /);
  }
});

test("the build's precheck fails fast, naming the fetch script, when a missing binary cannot be fetched", (t) => {
  const f = fixture(t);
  // A copy of the scripts and pins, so the fetch writes into the fixture and never this checkout.
  const tree = path.join(f.dir, "tree");
  for (const file of [
    "scripts/fetch-bundled.sh",
    "scripts/fetch-pinned.sh",
    "scripts/lib/download-retry.sh",
    "src-tauri/pins/git-ai-macos-arm64.pin",
  ]) {
    fs.mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(tree, file));
  }
  const bin = path.join(f.dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "uname"),
    '#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac\n',
    { mode: 0o755 },
  );
  // Offline: curl cannot resolve the host. Each call leaves a line, so the test counts attempts.
  // With CURL_SERVE set it answers 200 with a file that isn't the pinned binary instead.
  const calls = path.join(f.dir, "curl-calls");
  fs.writeFileSync(
    path.join(bin, "curl"),
    [
      "#!/bin/sh",
      `echo curl >>"${calls}"`,
      '[ -n "$CURL_SERVE" ] || exit 6',
      'while [ $# -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done',
      'echo "not the pinned binary" >"$out"',
      "printf 200",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const precheck = (env) => {
    fs.rmSync(calls, { force: true });
    const {
      DOWNLOAD_RETRY_BUDGET: _budget,
      DOWNLOAD_DEADLINE: _deadline,
      DOWNLOAD_RETRY_DELAYS: _delays,
      ...base
    } = process.env;
    const started = Date.now();
    const run = spawnSync("bash", [path.join(tree, "scripts/fetch-bundled.sh"), "--if-missing"], {
      cwd: f.dir,
      encoding: "utf8",
      env: { ...base, PATH: `${bin}:${process.env.PATH}`, ...env },
      timeout: 30_000,
    });
    const attempts = fs.existsSync(calls)
      ? fs.readFileSync(calls, "utf8").split("\n").length - 1
      : 0;
    return { run, attempts, seconds: (Date.now() - started) / 1000 };
  };
  // download-retry.sh's own pauses (5 s, 10 s, 20 s, ...) against the precheck's 30 s budget: an
  // attempt, 5 s, an attempt, 10 s, an attempt, then the 20 s pause would cross the deadline.
  // Without that budget (the default is 360 s) the run sleeps on and hits the timeout.
  const { run, attempts, seconds } = precheck({});
  assert.equal(run.status, 1, run.error?.message ?? run.stderr);
  assert.equal(attempts, 3);
  assert.ok(seconds >= 14 && seconds < 25, `${seconds} s`);
  assert.match(run.stderr, /download: retry budget spent: /);
  assert.match(run.stderr, /git-ai download failed \(curl exit 6/);
  assert.match(
    run.stderr,
    /The app bundle needs src-tauri\/resources\/git-ai; run scripts\/fetch-bundled\.sh once the download can succeed\.\n$/,
  );
  assert.equal(fs.existsSync(path.join(tree, "src-tauri/resources")), false);
  // A budget the caller set is kept: none at all means no attempt.
  const kept = precheck({ DOWNLOAD_RETRY_BUDGET: "0" });
  assert.equal(kept.run.status, 1, kept.run.stderr);
  assert.equal(kept.attempts, 0);
  assert.match(kept.run.stderr, /download: retry budget spent: /);
  // A download that arrives but fails its checksum is not a failed download: no hint to retry it.
  const wrong = precheck({ CURL_SERVE: "1" });
  assert.equal(wrong.run.status, 1, wrong.run.stderr);
  assert.equal(wrong.attempts, 1);
  assert.match(wrong.run.stderr, /git-ai SHA-256 mismatch: expected /);
  assert.doesNotMatch(wrong.run.stderr, /fetch-bundled/);
  assert.equal(fs.existsSync(path.join(tree, "src-tauri/resources")), false);
});

test("every Tauri build and dev path runs the precheck before anything else", () => {
  const precheck = "bash scripts/fetch-bundled.sh --if-missing && ";
  const commands = {};
  // The base config, and every config that replaces one of its before-commands (the webdriver
  // e2e build's tauri.e2e-windows.conf.json among them).
  for (const name of fs.readdirSync(path.join(root, "src-tauri"))) {
    if (!/^tauri(\..+)?\.conf\.json$/.test(name)) continue;
    const build = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", name), "utf8")).build;
    for (const key of ["beforeBuildCommand", "beforeDevCommand"]) {
      if (build?.[key] !== undefined) commands[`${name} ${key}`] = build[key];
    }
  }
  for (const where of [
    "tauri.conf.json beforeBuildCommand",
    "tauri.conf.json beforeDevCommand",
    "tauri.e2e-windows.conf.json beforeBuildCommand",
  ]) {
    assert.ok(where in commands, where);
  }
  for (const [where, command] of Object.entries(commands)) {
    assert.ok(command.startsWith(precheck), `${where}: ${command}`);
  }
  // dev-worktree.sh replaces beforeDevCommand inline, so it runs the precheck itself before Tauri
  // starts; scripts/dev-worktree.test.sh checks that.
});

test("the checksum uses sha256sum or shasum, whichever the host has, and needs one", (t) => {
  const which = (name) =>
    spawnSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
  const bash = which("bash");
  // A PATH holding only what the script runs besides the checksum tool, plus `tools`.
  const runWith = (f, tools, ...args) => {
    const bin = fs.mkdtempSync(path.join(f.dir, "bin-"));
    for (const name of ["dirname", "cp", "mktemp", "mkdir", "install", "mv", "rm", ...tools]) {
      fs.symlinkSync(which(name), path.join(bin, name));
    }
    return spawnSync(bash, [script, ...args], { cwd: f.dir, encoding: "utf8", env: { PATH: bin } });
  };
  for (const tool of ["sha256sum", "shasum"].filter(which)) {
    const f = fixture(t);
    const file = path.join(f.dir, "tool-linux");
    fs.writeFileSync(file, binary);
    const pin = f.pin({ asset: "tool-linux", sha256: f.sha256(file) });
    assertInstalled(f, runWith(f, [tool], pin, f.dest, "--from", file));
    fs.rmSync(path.dirname(f.dest), { recursive: true });
    const wrong = f.pin({ asset: "tool-linux", sha256: "0".repeat(64) });
    const run = runWith(f, [tool], wrong, f.dest, "--from", file);
    assert.equal(run.status, 1, tool);
    assert.match(run.stderr, /SHA-256 mismatch/, tool);
  }
  const f = fixture(t);
  const file = path.join(f.dir, "tool-linux");
  fs.writeFileSync(file, binary);
  const run = runWith(
    f,
    [],
    f.pin({ asset: "tool-linux", sha256: f.sha256(file) }),
    f.dest,
    "--from",
    file,
  );
  assert.equal(run.status, 1);
  assert.match(run.stderr, /neither sha256sum nor shasum is installed/);
  assert.equal(fs.existsSync(f.dest), false);
});
