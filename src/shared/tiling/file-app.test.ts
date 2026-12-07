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
    expect(fileAppOf("/x/a.html")?.save).toBe("auto");
    expect(fileAppOf("/x/a.ts")?.save).toBe("auto");
    expect(fileAppOf("/x/a.png")).toBeNull();
  });

  it("gives Markdown and HTML a Rendered · Source switch, and no other type one", () => {
    for (const path of ["/x/a.md", "/x/a.html"])
      expect(fileAppOf(path)?.modes?.map((m) => [m.id, m.label, m.key])).toEqual([
        ["rendered", "Rendered", undefined],
        ["source", "Source", "CmdOrCtrl+Shift+V"],
      ]);
    expect(fileAppOf("/x/a.ts")?.modes).toBeUndefined();
    expect(fileAppOf("/x/a.excalidraw")?.modes).toBeUndefined();
  });
});
