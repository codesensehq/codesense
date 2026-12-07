// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  hostileDocx,
  PAGE_TEXT,
  plainDocx,
  REMOTE_IMAGE,
} from "../../../../tests/fixtures/file-apps/docx";

import { docxToHtml } from "./docx-convert";
import { sanitizeDocHtml } from "./docx-sanitize";

// A copy made here: the Buffer's own ArrayBuffer comes from another realm than the test DOM's.
const toArrayBuffer = (bytes: Buffer): ArrayBuffer => new Uint8Array(bytes).buffer;

describe("a Word file on its way to the page", () => {
  it("keeps its headings and text", async () => {
    const html = sanitizeDocHtml(await docxToHtml(toArrayBuffer(plainDocx())));
    const host = document.createElement("div");
    host.innerHTML = html;
    expect(host.querySelector("h1")?.textContent).toBe(PAGE_TEXT);
    expect(host.querySelector("h2")?.textContent).toBe("Goals");
    expect(host.textContent).toContain("Body paragraph 3.");
  });

  it("renders a file with a script, a script link and a remote picture inert", async () => {
    const converted = await docxToHtml(toArrayBuffer(hostileDocx()));
    const host = document.createElement("div");
    host.innerHTML = sanitizeDocHtml(converted);
    // The text of the script is words on the page, never an element.
    expect(host.querySelector("script")).toBeNull();
    expect(host.textContent).toContain("<script>window.__pwned = 1</script>");
    expect(host.querySelector("h1")?.textContent).toBe(PAGE_TEXT);
    // The script link has no address left; the web link stays a link.
    const hrefs = [...host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs.some((href) => /^javascript:/i.test(href ?? ""))).toBe(false);
    expect(hrefs).toContain("https://example.com/plan");
    // No picture at a remote address, and no attribute that runs.
    expect(host.querySelectorAll("img")).toHaveLength(0);
    expect(host.innerHTML).not.toContain(REMOTE_IMAGE);
    for (const el of host.querySelectorAll("*"))
      for (const attr of el.getAttributeNames()) expect(attr).not.toMatch(/^on/i);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });
});
