// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { safeLink } from "./sheet-link";

describe("which links a sheet may open", () => {
  it("keeps web and mail addresses", () => {
    expect(safeLink("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeLink(" http://example.com ")).toBe("http://example.com");
    expect(safeLink("mailto:a@example.com")).toBe("mailto:a@example.com");
  });

  it("drops script, file, data and anything unparseable", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>1</script>",
      "vbscript:x",
      "https://",
      "//example.com",
      "",
    ])
      expect(safeLink(bad)).toBeUndefined();
    expect(safeLink(undefined)).toBeUndefined();
    expect(safeLink({ href: "https://example.com" })).toBeUndefined();
  });
});
