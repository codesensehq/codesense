// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";
import { cliHostRoot, inTerminalArea } from "./cli-host";

afterEach(() => {
  document.body.innerHTML = "";
});
it("returns no focus root before the CLI mounts, even with a quick-view terminal", () => {
  document.body.innerHTML =
    '<div data-agent-row-popup><div class="xterm"><textarea></textarea></div></div>';
  expect(cliHostRoot()).toBeNull();
});
it("returns only the CLI host when another terminal is elsewhere", () => {
  document.body.innerHTML =
    '<div class="xterm"><textarea></textarea></div><div data-xterm-host></div>';
  expect(cliHostRoot()).toBe(document.querySelector("[data-xterm-host]"));
});

describe("inTerminalArea", () => {
  const at = (selector: string) => document.querySelector(selector);

  it("holds anywhere in the CLI's host", () => {
    document.body.innerHTML = '<div data-xterm-host><button id="pill"></button></div>';
    expect(inTerminalArea(at("#pill"))).toBe(true);
  });

  it("holds in a slot area's terminal tile, its bar and its terminal", () => {
    document.body.innerHTML =
      '<section data-tile-area="main"><div data-tile-frame="ws-1"><button id="pill"></button>' +
      '<div data-terminal-session-id="s1"><textarea id="term"></textarea></div></div></section>';
    expect(inTerminalArea(at("#pill"))).toBe(true);
    expect(inTerminalArea(at("#term"))).toBe(true);
  });

  it("is false in a slot area's file tile and outside every area", () => {
    document.body.innerHTML =
      '<section data-tile-area="main"><div data-tile-frame="doc:a.md"><div id="editor"></div></div></section>' +
      '<div data-terminal-session-id="s1"><div data-tile-frame="x"><textarea id="stray"></textarea></div></div>';
    expect(inTerminalArea(at("#editor"))).toBe(false);
    expect(inTerminalArea(at("#stray"))).toBe(false);
    expect(inTerminalArea(null)).toBe(false);
  });
});
