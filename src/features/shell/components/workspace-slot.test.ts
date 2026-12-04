// SPDX-License-Identifier: MIT
/**
 * Every window place that shows a workspace is one component, `WorkspaceSlot`, drawing it through
 * the one tile host (`TileHostMount`) the satellite window uses too. The slot code holds no tile
 * tree, split or tab logic of its own: that lives in the tiling kit and the tile host.
 */
import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
const sources = (dir: string) =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|__tests__|__fixtures__/.test(file))
    .map((file) => `${dir}/${file}`);
const imports = (path: string) =>
  [...code(path).matchAll(/\bfrom\s+"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/g)].map(
    (m) => m[1] ?? m[2],
  );

/** The modules that hold a tile tree, its splits, its tabs or the tile host itself. */
const TILING =
  /(?:^|\/)(?:mosaic-tree|mosaic-view|stabilize-tree|width-solver|tile-group|tile-tabs|tile-drag|tile-drops|zones|kit-op|apply-kit-op|layout-restore|layout-undo|tile-arrangement|cell-tabs|tile-host-mount|terminal-split-divider|terminal-layout-projection)$/;

describe("one slot host", () => {
  it("the bottom slot is a WorkspaceSlot, and the workbench mounts no other tile host", () => {
    const workbench = code("src/features/shell/components/workbench.tsx");
    expect(workbench).toMatch(/<WorkspaceSlot\s[^>]*place="bottom"/);
    expect(workbench).not.toMatch(/<(?:GlobalCli|TileHostMount|TileHost)\b/);
  });

  it("a WorkspaceSlot draws its workspace through TileHostMount, the satellite's host too", () => {
    expect(code("src/features/shell/components/workspace-slot.tsx")).toMatch(/<GlobalCli\b/);
    expect(code("src/features/viewer/components/global-cli.tsx")).toMatch(/<TileHostMount\b/);
    expect(code("src/shared/windows/satellite-shell.tsx")).toMatch(/<TileHostMount\b/);
    // The kit's TileHost is mounted only by TileHostMount (and the mock harnesses).
    const hosts = sources("src")
      .filter((file) => /<TileHost\b/.test(code(file)))
      .filter((file) => !file.startsWith("src/app/mock/"));
    expect(hosts).toEqual(["src/features/shell/components/tile-host-mount.tsx"]);
  });

  it("a WorkspaceSlot holds no dock and no tiling of its own", () => {
    const slot = "src/features/shell/components/workspace-slot.tsx";
    expect(imports(slot).filter((spec) => TILING.test(spec) || /dock|agents/i.test(spec))).toEqual(
      [],
    );
  });

  it("nothing offers to open a workspace in main, which has no tile host yet", () => {
    const offers = sources("src").filter((file) =>
      /\b(?:Open|Move|Show|New workspace) (?:in|to) (?:▸ )?Main\b|Open in ▸|"Main ·/.test(
        code(file),
      ),
    );
    expect(offers).toEqual([]);
  });

  it("the slot code (src/features/shell/slots) imports no tile tree, split or tab module", () => {
    const offenders = sources("src/features/shell/slots").flatMap((file) =>
      imports(file)
        .filter((spec) => TILING.test(spec))
        .map((spec) => `${file}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });
});
