// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTENT_SCAN_TIMED_OUT } from "./content-scan-queue";
import { SCAN_FAILURE_PREFIXES, parseScanFailure } from "./parse-scan-failure";
import type { DerivedPipelineTree } from "./types";

function dir(absoluteDirPath: string, subEpics: DerivedPipelineTree[] = []): DerivedPipelineTree {
  const root = "/ctx/acme";
  const dirPath = absoluteDirPath === root ? "" : absoluteDirPath.slice(root.length + 1);
  return {
    dirPath,
    dirName: dirPath.split("/").pop() ?? "",
    absoluteDirPath,
    stories: [],
    docs: [],
    subEpics,
    orderError: null,
    mainDoc: null,
  };
}

const held = dir("/ctx/acme", [
  dir("/ctx/acme/reviews", [dir("/ctx/acme/reviews/2026-11"), dir("/ctx/acme/reviews/2026-11b")]),
  dir("/ctx/acme/a: b", [dir("/ctx/acme/a: b/x")]),
]);

// Verbatim shapes of the scanner's errors (`pipeline_scanner/walk.rs`, `pipeline_scanner.rs`).
const denied =
  "Failed to read directory: /ctx/acme/reviews/2026-11: Permission denied (os error 13)";
const missing =
  "Failed to read directory: /ctx/acme/reviews/2026-11: No such file or directory (os error 2)";
const ioError =
  "Failed to read directory: /ctx/acme/reviews/2026-11: Input/output error (os error 5)";
const fileFailure = "Failed to read content file: /ctx/acme/reviews/2026-11/A-1-a.md";
const pathless = "Failed to read directory: Permission denied (os error 13)";

describe("parseScanFailure", () => {
  it("marks the failing folder and takes the cause from the OS tail", () => {
    expect(parseScanFailure(denied, held)).toMatchObject({
      cause: "permission",
      dirPath: "reviews/2026-11",
      absoluteDirPath: "/ctx/acme/reviews/2026-11",
      path: "reviews/2026-11",
      raw: denied,
    });
    expect(parseScanFailure(missing, held).cause).toBe("missing");
    expect(parseScanFailure(ioError, held).cause).toBe("disk");
  });

  it("marks a content file's parent folder", () => {
    expect(parseScanFailure(fileFailure, held)).toMatchObject({
      cause: "disk",
      absoluteDirPath: "/ctx/acme/reviews/2026-11",
    });
  });

  it("never splits a path on `: `", () => {
    const error = "Failed to read directory: /ctx/acme/a: b/x: Permission denied (os error 13)";
    expect(parseScanFailure(error, held)).toMatchObject({
      cause: "permission",
      absoluteDirPath: "/ctx/acme/a: b/x",
    });
  });

  it("takes the longest folder, and never a sibling that only shares a prefix", () => {
    expect(parseScanFailure(denied, held).absoluteDirPath).toBe("/ctx/acme/reviews/2026-11");
    const sibling =
      "Failed to read directory: /ctx/acme/reviews/2026-11b: Permission denied (os error 13)";
    expect(parseScanFailure(sibling, held).absoluteDirPath).toBe("/ctx/acme/reviews/2026-11b");
    const onlyParent =
      "Failed to read directory: /ctx/acme/reviews/2026-1: Permission denied (os error 13)";
    expect(parseScanFailure(onlyParent, held).absoluteDirPath).toBe("/ctx/acme/reviews");
  });

  it("names the path between the prefix and the OS tail when no held folder matches", () => {
    expect(parseScanFailure(missing, null)).toMatchObject({
      cause: "missing",
      absoluteDirPath: null,
      path: "/ctx/acme/reviews/2026-11",
    });
  });

  it("reads the cause of the path-less form and marks nothing", () => {
    expect(parseScanFailure(pathless, held)).toMatchObject({
      cause: "permission",
      absoluteDirPath: null,
      path: null,
    });
  });

  it("maps a stall, a crashed scan and anything else, and never throws", () => {
    expect(parseScanFailure(CONTENT_SCAN_TIMED_OUT, null).cause).toBe("timedOut");
    expect(
      parseScanFailure(
        "Loading team context timed out. Retry after workspace setup finishes.",
        null,
      ).cause,
    ).toBe("timedOut");
    expect(
      parseScanFailure("scan_pipeline_tree task panicked: JoinError::Panic(Id(7), ...)", held)
        .cause,
    ).toBe("crashed");
    for (const junk of ["", "boom", "Failed to read directory: ", ": (os error )", "\u0000"]) {
      expect(() => parseScanFailure(junk, held)).not.toThrow();
      expect(parseScanFailure(junk, held).absoluteDirPath).toBeNull();
    }
    expect(parseScanFailure("boom", held)).toMatchObject({ cause: "unknown", raw: "boom" });
  });
});

// The prefixes are a contract with the Rust scanner: rewording them there must fail here.
describe("scanner error prefixes (drift guard)", () => {
  const rust = (rel: string) =>
    readFileSync(resolve(__dirname, "../../../../src-tauri/src/commands", rel), "utf-8");

  it("matches the format strings the scanner builds", () => {
    const walk = rust("pipeline_scanner/walk.rs");
    const scanner = rust("pipeline_scanner.rs");
    expect(SCAN_FAILURE_PREFIXES.directory).toBe("Failed to read directory: ");
    expect(SCAN_FAILURE_PREFIXES.contentFile).toBe("Failed to read content file: ");
    expect(walk).toContain(
      `format!("${SCAN_FAILURE_PREFIXES.directory}{}: {}", path.display(), error)`,
    );
    expect(walk).toContain(`format!("${SCAN_FAILURE_PREFIXES.directory}{}", e)`);
    expect(walk).toContain(`format!("${SCAN_FAILURE_PREFIXES.contentFile}{}", path.display())`);
    expect(scanner).toContain(`format!("${SCAN_FAILURE_PREFIXES.contentFile}{}", path.display())`);
    expect(scanner).toContain(`error.starts_with("${SCAN_FAILURE_PREFIXES.directory.trimEnd()}")`);
    expect(rust("async_helpers.rs")).toContain('format!("{} task panicked: {}", label, e)');
  });
});
