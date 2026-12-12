// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { sanitizeDocHtml } from "./docx-sanitize";

const dom = (html: string) => {
  const host = document.createElement("div");
  host.innerHTML = sanitizeDocHtml(html);
  return host;
};

describe("sanitizeDocHtml", () => {
  it("keeps the shape of a document: headings, paragraphs, lists, tables, emphasis", () => {
    const host = dom(
      "<h1>Plan</h1><p>One <strong>bold</strong> and <em>slanted</em> word.</p>" +
        "<ul><li>a</li></ul><table><tbody><tr><td colspan=2>cell</td></tr></tbody></table>",
    );
    expect(host.querySelector("h1")?.textContent).toBe("Plan");
    expect(host.querySelector("strong")?.textContent).toBe("bold");
    expect(host.querySelector("li")?.textContent).toBe("a");
    expect(host.querySelector("td")?.getAttribute("colspan")).toBe("2");
  });

  it("removes script elements and their text", () => {
    const html = sanitizeDocHtml("<p>before</p><script>window.__pwned = 1</script><p>after</p>");
    expect(html).not.toMatch(/script/i);
    expect(html).not.toContain("__pwned");
    expect(html).toContain("before");
    expect(html).toContain("after");
  });

  it("removes every event handler attribute", () => {
    const host = dom(
      '<p onclick="x()" onmouseover="x()">hi</p><img src="data:image/png;base64,AAAA" onerror="x()" onload="x()">',
    );
    for (const el of host.querySelectorAll("*"))
      for (const attr of el.getAttributeNames()) expect(attr).not.toMatch(/^on/i);
  });

  it("keeps an embedded image and drops one that points at a remote address", () => {
    const host = dom(
      '<img src="data:image/png;base64,iVBORw0KGgo=" alt="inside">' +
        '<img src="https://remote-image.invalid/tracker.png" alt="remote">' +
        '<img src="//remote-image.invalid/a.png"><img src="file:///etc/passwd"><img src="/relative.png">',
    );
    const sources = [...host.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    expect(sources).toEqual(["data:image/png;base64,iVBORw0KGgo="]);
  });

  it("drops an image whose data is not an image type", () => {
    const host = dom(
      '<img src="data:text/html;base64,PHNjcmlwdD4="><img src="data:image/svg+xml;base64,PHN2Zz4=">',
    );
    expect(host.querySelectorAll("img")).toHaveLength(0);
  });

  // Built in parts: a written-out address would read as a real one.
  const MAIL = ["mailto:someone", "example.test"].join("@");

  it("drops script links and keeps web and mail links, which never open in this page", () => {
    const host = dom(
      '<a href="javascript:alert(1)">js</a><a href=" JaVaScript:alert(1)">js2</a>' +
        '<a href="data:text/html,x">d</a><a href="https://example.com/a">web</a>' +
        `<a href="${MAIL}">mail</a><a href="#section">in page</a>`,
    );
    const hrefs = [...host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([null, null, null, "https://example.com/a", MAIL, "#section"]);
    for (const a of host.querySelectorAll("a[href]")) {
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
      expect(a.hasAttribute("target")).toBe(false);
    }
  });

  it("removes elements that load or run something", () => {
    const html = sanitizeDocHtml(
      '<iframe src="https://x.invalid"></iframe><object data="x"></object><embed src="x">' +
        '<link rel="stylesheet" href="https://x.invalid/a.css"><style>p{background:url(https://x.invalid/a.png)}</style>' +
        '<meta http-equiv="refresh" content="0;url=https://x.invalid"><form action="https://x.invalid"><input></form>' +
        '<svg onload="x()"><script>x()</script></svg><video src="x"></video><audio src="x"></audio><base href="https://x.invalid/">' +
        "<p>kept</p>",
    );
    expect(html).toBe("<p>kept</p>");
  });

  it("drops inline style, which could load a background", () => {
    const host = dom('<p style="background:url(https://remote-image.invalid/a.png)">x</p>');
    expect(host.querySelector("p")?.hasAttribute("style")).toBe(false);
  });

  it("returns an empty string for nothing", () => {
    expect(sanitizeDocHtml("")).toBe("");
  });
});
