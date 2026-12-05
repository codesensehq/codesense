// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { colourForHandle, colourForRole, roleLabelColour } from "./role-colour";

describe("role colours", () => {
  it("gives each named role its colour", () => {
    expect(colourForRole("researcher")).toBe("#a8d64a");
    expect(colourForRole("reviewer")).toBe("#56d4bc");
    for (const role of ["tester", "writer", "builder"]) expect(colourForRole(role)).toMatch(/^#/);
  });

  it("tells researcher from reviewer, and every role from every other", () => {
    const roles = ["researcher", "reviewer", "tester", "writer", "builder"];
    const colours = roles.map((r) => colourForRole(r));
    expect(new Set(colours).size).toBe(roles.length);
  });

  it("reads a role without regard to case, space or a leading #", () => {
    expect(colourForRole(" #Reviewer ")).toBe(colourForRole("reviewer"));
  });

  it("has no colour for an unknown role, and falls back to the handle's", () => {
    expect(colourForRole("scribe")).toBeNull();
    expect(colourForRole("toString")).toBeNull();
    expect(colourForRole(undefined)).toBeNull();
    expect(roleLabelColour("scribe", "h-1")).toBe(colourForHandle("h-1"));
    expect(roleLabelColour("builder", "h-1")).toBe(colourForRole("builder"));
  });
});
