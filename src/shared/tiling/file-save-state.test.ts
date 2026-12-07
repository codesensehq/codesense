// SPDX-License-Identifier: MIT
/** Save state per file, and outside-change tracking that skips the app's own write echoes. */
import { afterEach, describe, expect, it } from "vitest";

import {
  OUTSIDE_WRITER,
  OWN_WRITE_ECHO_MS,
  clearOutsideUpdate,
  fileSaveStateOf,
  noteFileWriter,
  noteOutsideChange,
  noteOwnWrite,
  outsideUpdateOf,
  resetFileSaveStateForTests,
  setFileSaveState,
} from "./file-save-state";

afterEach(resetFileSaveStateForTests);

describe("file save state", () => {
  it("reads idle until a state is set", () => {
    expect(fileSaveStateOf("/a.md")).toEqual({ kind: "idle" });
    setFileSaveState("/a.md", { kind: "error", message: "no space" });
    expect(fileSaveStateOf("/a.md")).toEqual({ kind: "error", message: "no space" });
  });
});

describe("outside changes", () => {
  it("records a change as outside CodeSense, or under the writer's name when known", () => {
    expect(noteOutsideChange("/a.md", 10)).toBe(true);
    expect(outsideUpdateOf("/a.md")).toEqual({ name: OUTSIDE_WRITER, at: 10 });
    noteFileWriter("/a.md", "coordinator");
    noteOutsideChange("/a.md", 20);
    expect(outsideUpdateOf("/a.md")?.name).toBe("coordinator");
    clearOutsideUpdate("/a.md");
    expect(outsideUpdateOf("/a.md")).toBeNull();
  });

  it("ignores the echo of its own write, but not a later change", () => {
    noteOwnWrite("/a.md", 1000);
    expect(noteOutsideChange("/a.md", 1500)).toBe(false);
    expect(outsideUpdateOf("/a.md")).toBeNull();
    expect(noteOutsideChange("/a.md", 1000 + OWN_WRITE_ECHO_MS + 1)).toBe(true);
  });
});
