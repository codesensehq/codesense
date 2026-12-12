// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  baseOf,
  firstFreeName,
  nameError,
  readOnlyReason,
  startingName,
  targetFolder,
} from "./new-doc-names";

describe("targetFolder", () => {
  const root = "/org/team/content";

  it("is the selected tree folder first", () => {
    expect(
      targetFolder({ selectedFolder: `${root}/docs`, focusedFile: `${root}/notes/a.md`, root }),
    ).toBe(`${root}/docs`);
  });

  it("is the focused file's folder when no folder is selected", () => {
    expect(targetFolder({ selectedFolder: null, focusedFile: `${root}/notes/a.md`, root })).toBe(
      `${root}/notes`,
    );
  });

  it("is the root with neither", () => {
    expect(targetFolder({ selectedFolder: null, focusedFile: null, root })).toBe(root);
  });
});

describe("free names", () => {
  it("numbers from 2: Untitled.md, Untitled 2.md", () => {
    expect(startingName("Untitled", ".md", 1)).toBe("Untitled.md");
    expect(startingName("Untitled", ".md", 2)).toBe("Untitled 2.md");
    expect(startingName("Untitled drawing", ".excalidraw", 3)).toBe(
      "Untitled drawing 3.excalidraw",
    );
    expect(startingName("New folder", "", 2)).toBe("New folder 2");
  });

  it("takes the first name that is free", () => {
    const taken = new Set(["Untitled.md", "Untitled 2.md"]);
    expect(firstFreeName("Untitled", ".md", (n) => taken.has(n))).toBe("Untitled 3.md");
    expect(firstFreeName("Untitled", ".md", () => false)).toBe("Untitled.md");
  });

  it("reads a taken name without regard to case", () => {
    const taken = new Set(["untitled.md"]);
    expect(
      firstFreeName("Untitled", ".md", (n) => [...taken].some((t) => t === n.toLowerCase())),
    ).toBe("Untitled 2.md");
  });

  it("gives up past the limit", () => {
    expect(firstFreeName("Untitled", ".md", () => true, 5)).toBeNull();
  });
});

describe("nameError", () => {
  const siblings = new Set(["a.md", "Notes"]);

  it("passes a free name", () => {
    expect(nameError("idea.md", siblings)).toBeNull();
  });

  it("refuses an empty name and a path", () => {
    expect(nameError("  ", siblings)).toBe("Type a name");
    expect(nameError("..", siblings)).toBe("Type a name");
    expect(nameError("a/b.md", siblings)).toBe("Names can't contain / or :");
    expect(nameError("a:b.md", siblings)).toBe("Names can't contain / or :");
  });

  it("names a taken name, whatever its case", () => {
    expect(nameError("a.md", siblings)).toBe("A file named “a.md” already exists here");
    expect(nameError("notes", siblings)).toBe("A file named “notes” already exists here");
  });

  it("lets the row keep its own name", () => {
    expect(nameError("A.md", siblings, "a.md")).toBeNull();
  });
});

describe("baseOf and readOnlyReason", () => {
  it("keeps the extension out of what is selected", () => {
    expect(baseOf("Untitled.md")).toBe("Untitled");
    expect(baseOf("New folder")).toBe("New folder");
    expect(baseOf(".gitignore")).toBe(".gitignore");
  });

  it("says installed files are read-only", () => {
    expect(readOnlyReason("installed://owner/repo/docs")).toBe("Installed files are read-only");
    expect(readOnlyReason("/org/team/content")).toBeNull();
  });
});
