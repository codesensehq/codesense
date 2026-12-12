// SPDX-License-Identifier: MIT
/** The file-app registry: the four first-slice types resolve from a path. */
import { describe, expect, it } from "vitest";

import { getViewerFileType } from "@/shared/lib/viewer-file-type";

import { fileAppOf, fileApps } from "./file-app";

describe("file apps", () => {
  it("registers markdown, html, code, excalidraw, pdf, doc and sheet", () => {
    expect(
      fileApps()
        .map((a) => a.id)
        .sort(),
    ).toEqual(["code", "doc", "excalidraw", "html", "markdown", "pdf", "sheet"]);
  });

  it("registers PDF, Word and Excel as read-only types with their own page look", () => {
    for (const [path, id, classic] of [
      ["/x/a.pdf", "pdf", true],
      ["/x/a.docx", "doc", false],
      ["/x/a.xlsx", "sheet", false],
      ["/x/a.xls", "sheet", false],
    ] as const) {
      const spec = fileAppOf(path);
      expect(spec?.id).toBe(id);
      expect(spec?.save).toBe("none");
      expect(spec?.modes).toBeUndefined();
      // PDF opens Classic until the person chooses Match theme.
      expect(spec?.page).toEqual({ classic });
    }
  });

  it("is found by the file's own viewer type: one name per type, no second table", () => {
    const sample: Record<string, string> = {
      markdown: "a.md",
      html: "a.html",
      code: "a.ts",
      excalidraw: "a.excalidraw",
      pdf: "a.pdf",
      doc: "a.docx",
      sheet: "a.xlsx",
    };
    for (const app of fileApps()) {
      const path = sample[app.id];
      expect(path, app.id).toBeDefined();
      expect(getViewerFileType(path!)).toBe(app.id);
      expect(fileAppOf(path!)).toBe(app);
    }
    expect(fileAppOf("photo.png")).toBeNull();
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
