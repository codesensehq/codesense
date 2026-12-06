// SPDX-License-Identifier: MIT
/**
 * Every way to the Foreman goes through `openForeman`, whose show lands the Foreman workspace in
 * the foreground, which is main when main is the slot. So no caller can open it in the bottom by
 * another path: the files that name `openForeman`, the show and the landing, and the Foreman
 * workspace's id are listed here, and a new one is sorted before it lands.
 */
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../..");

/** Every source file under `src`, tests and guards aside, by its path from `src`. */
function sources(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [relative(SRC, path)]
      : [];
  });
}

/** The source with comments blanked, so a mention in prose is not code. */
const code = (file: string) =>
  readFileSync(resolve(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");

const naming = (symbol: string) => {
  const pattern = new RegExp(`\\b${symbol}\\b`);
  return sources()
    .filter((file) => pattern.test(code(file)))
    .sort();
};

describe("the ways to the Foreman", () => {
  it("are the callers of openForeman: the identity menu, the palette and the chat overlay", () => {
    expect(naming("openForeman")).toEqual([
      "features/foreman/open-foreman.ts",
      // The palette's handler, which the mount fills with openForeman.
      "features/home-base/command-palette/command-palette-items.ts",
      "features/home-base/command-palette/command-palette-mount.tsx",
      "features/inbox/components/chat-overlay.tsx",
      "features/shell/components/identity-menu.tsx",
      // The bar's Foreman pin, which says so when the docs repo isn't connected.
      "features/shell/components/pinned-edge.tsx",
    ]);
  });

  it.each(["showForemanWorkspace", "landOnForeman"])(
    "%s is called by openForeman's module alone",
    (symbol) => {
      expect(naming(symbol)).toEqual([
        "features/foreman/open-foreman.ts",
        "features/viewer/lib/named-workspaces-app.ts",
      ]);
    },
  );

  it("the Foreman workspace's id is shown by the named workspaces' app alone", () => {
    expect(naming("FOREMAN_WORKSPACE_ID")).toEqual([
      // The mock backend, which refuses its delete.
      "app/mock/handlers/named-workspaces.ts",
      // The first launch's slot defaults: data the generic applier places (`slot-defaults.ts`).
      "features/shell/lib/first-launch-slots.ts",
      // The right edge's Foreman button reads whether an area shows it.
      "features/shell/lib/notes-state.ts",
      "features/viewer/lib/named-workspaces-app.ts",
      "shared/lib/foreman-workspace.ts",
      // The store, which makes sure its saved record exists.
      "shared/stores/named-workspaces.ts",
    ]);
  });
});
