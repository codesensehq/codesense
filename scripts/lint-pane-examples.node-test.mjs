// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mcpTileProblems } from "./lint-pane-examples.mjs";

const tile = (script, caps = "mcp:call:my-server") =>
  `<meta name="codesense:capabilities" content="${caps}" /><script>${script}</script>`;

test("the shipped MCP example tiles pass", () => {
  for (const name of ["inbox-glance", "mcp-tool-rows"]) {
    const path = `codesense-docs/getting-started/content/examples/dashboards/${name}.html`;
    assert.deepEqual(mcpTileProblems(readFileSync(path, "utf8")), [], path);
  }
});

test("an MCP tile may not write server text as HTML", () => {
  for (const sink of [
    "row.innerHTML = text;",
    "row.innerHTML += text;",
    "row.outerHTML = text;",
    "row.insertAdjacentHTML('beforeend', text);",
    "document.write(text);",
  ])
    assert.equal(mcpTileProblems(tile(sink)).length, 1, sink);
  assert.deepEqual(mcpTileProblems(tile("row.textContent = text; if (a.innerHTML === b) {}")), []);
});

test("an MCP tile never names a token", () => {
  assert.equal(mcpTileProblems(tile("headers: {Authorization: 'Bearer x'}")).length, 1);
  assert.equal(mcpTileProblems(tile("const access_token = '';")).length, 1);
  assert.deepEqual(mcpTileProblems(tile("const more = /page_token/.test(text);")), []);
});

test("a page that calls no MCP server is not held to it", () => {
  assert.deepEqual(mcpTileProblems(tile("row.innerHTML = text;", "sessions:read")), []);
});
