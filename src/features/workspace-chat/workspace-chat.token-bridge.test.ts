// SPDX-License-Identifier: MIT
/**
 * The kit's GIF picker and stage run in the app with styles:false, so every `--cs-*` token their
 * `.cs-gif` rules read must resolve here: defined by the app's theme tokens or mapped on
 * `.wc-compose`. A new token in the kit, or a removed mapping, fails this. The chat's own `--wc-*`
 * tokens must resolve too: each read is declared, and none wraps a full-colour token in hsl().
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOKEN_SOURCES } from "@/features/dashboard/components/doc-theme";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const chatCss = read("src-tauri/src/http/routes/dashboard_kit/chat.css");
const themeCss = read("src/styles/theme-tokens.css");
const chatAppCss = read("src/features/workspace-chat/workspace-chat.css");

const declared = (css: string) => new Set([...css.matchAll(/(--cs-[\w-]+)\s*:/g)].map((m) => m[1]));
/** The declarations of the first rule whose selector is exactly `selector`. */
function block(css: string, selector: string): Map<string, string> {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `${selector} rule`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return new Map(
    [...body.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [
      m[1],
      m[2].trim(),
    ]),
  );
}

const gifRules = [...chatCss.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, sel]) =>
  sel.split(",").some((s) => s.trim().startsWith(".cs-gif")),
);
/** Each `var(--cs-x)` the GIF rules read with no fallback of their own. */
const gifTokens = new Set(
  gifRules.flatMap(([, , body]) => [...body.matchAll(/var\((--cs-[\w-]+)\s*\)/g)].map((m) => m[1])),
);
const bridge = block(chatAppCss, ".wc-compose");
const themeTokens = declared(themeCss);

describe("the composer's --cs-* token bridge", () => {
  it("reads the kit's GIF rules", () => {
    expect(gifRules.length).toBeGreaterThan(20);
    expect(gifTokens).toContain("--cs-bg");
  });

  it("resolves every token the GIF rules read", () => {
    const unresolved = [...gifTokens].filter((t) => !themeTokens.has(t) && !bridge.has(t));
    expect(unresolved).toEqual([]);
  });

  it("maps every TOKEN_SOURCES token the app doesn't define, onto app tokens", () => {
    const missing = TOKEN_SOURCES.map(([token]) => token).filter(
      (t) => !themeTokens.has(t) && !bridge.has(t),
    );
    expect(missing).toEqual([]);
  });

  it("maps the focus ring and the control border explicitly", () => {
    expect(bridge.get("--cs-focus-ring")).toBe("var(--ring)");
    expect(bridge.get("--cs-border-control")).toBe("var(--input)");
  });

  it("uses no literal colour", () => {
    for (const [token, value] of bridge)
      expect(value, token).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl\(/i);
  });
});

/** Every file under `dir` (relative to the repo) ending in one of `exts`. */
const files = (dir: string, exts: string[]): string[] =>
  readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
    .filter((f) => exts.some((e) => f.endsWith(e)))
    .map((f) => join(dir, f));

describe("the chat's --wc-* tokens", () => {
  const inboxCss = read("src/features/inbox/inbox.css");
  const css = [chatAppCss, inboxCss];
  // The message row sets the identity tokens inline, as `["--wc-role" as string]`.
  const inline = read("src/features/workspace-chat/components/workspace-chat-message-row.tsx");
  const wcDeclared = new Set([
    ...css.flatMap((c) => [...c.matchAll(/(--wc-[\w-]+)\s*:/g)].map((m) => m[1])),
    ...[...inline.matchAll(/\["(--wc-[\w-]+)"/g)].map((m) => m[1]),
  ]);

  it("declares every one read with no fallback", () => {
    const read = new Set(
      css.flatMap((c) => [...c.matchAll(/var\((--wc-[\w-]+)\s*\)/g)].map((m) => m[1])),
    );
    expect(read.size).toBeGreaterThan(10);
    expect([...read].filter((t) => !wcDeclared.has(t))).toEqual([]);
  });

  it("wraps no token in hsl() anywhere in src: the app's colour tokens are full colours", () => {
    const hits = files("src", [".css", ".ts", ".tsx"])
      .filter((f) => !f.endsWith("token-bridge.test.ts"))
      .filter((f) => read(f).includes("hsl(var("));
    expect(hits).toEqual([]);
  });

  it("reads the warning from the app's warning text token, with no literal colour", () => {
    const wc = block(chatAppCss, ".wc");
    expect(wc.get("--wc-warning")).toBe("var(--cs-warning-text)");
    for (const [token, value] of wc)
      expect(value, token).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl\(/i);
  });

  it("colours the composers' GIF, emoji and lone-emoji rules with tokens only", () => {
    const rules = (css: string) =>
      [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
        ([, sel]) => /gif|emoji|lone/.test(sel),
      );
    const chosen = [
      ...rules(chatAppCss),
      ...rules(read("src/features/inbox/inbox.css")),
      ...rules(chatCss).filter(([sel]) => sel.includes(".cs-emoji")),
    ];
    expect(chosen.length).toBeGreaterThan(40);
    const literal = chosen
      .filter(([, , body]) => /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\((?!var)/i.test(body))
      .map(([sel]) => sel.trim());
    expect(literal).toEqual([]);
  });
});
