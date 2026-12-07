// SPDX-License-Identifier: MIT
/** The file-app registry: the four first-slice types resolve from a path. */
import { describe, expect, it } from "vitest";

import { fileAppOf, fileApps } from "./file-app";

describe("file apps", () => {
  it("registers markdown, html, code and excalidraw", () => {
    expect(
      fileApps()
        .map((a) => a.id)
        .sort(),
    ).toEqual(["code", "excalidraw", "html", "markdown"]);
  });

  it("resolves a spec from a path, and saves by type", () => {
    expect(fileAppOf("/x/a.md")?.id).toBe("markdown");
    expect(fileAppOf("/x/a.md")?.save).toBe("auto");
    expect(fileAppOf("/x/a.excalidraw")?.save).toBe("auto");
    expect(fileAppOf("/x/a.html")?.save).toBe("none");
    expect(fileAppOf("/x/a.png")).toBeNull();
  });
});
