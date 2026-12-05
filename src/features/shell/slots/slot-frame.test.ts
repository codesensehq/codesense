// SPDX-License-Identifier: MIT
/**
 * Every window place that shows a workspace is the same two layers: its frame (`SlotFrame`), and
 * `WorkspaceSlot`, drawing the workspace through the one tile host (`TileHostMount`) the satellite
 * window uses too. The slot code holds no tile tree, split or tab logic of its own: that lives in
 * the tiling kit and the tile host.
 */
import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../..");
const FRAME = "src/features/shell/slots/slot-frame.tsx";
const SLOT = "src/features/shell/slots/workspace-slot.tsx";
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

/** The modules that hold a tile tree, its splits, its tabs or the tile host itself, and the
 *  tiling kit's barrel, which re-exports them. */
const TILING =
  /(?:^|\/)(?:mosaic-tree|mosaic-view|stabilize-tree|width-solver|tile-group|tile-tabs|tile-drag|tile-drops|zones|kit-op|apply-kit-op|layout-restore|layout-undo|tile-arrangement|tile-host-mount|terminal-split-divider|terminal-layout-projection)$|(?:^|\/)tiling(?:\/index)?$/;
/** How many elements of `tag` the source draws. */
const elements = (source: string, tag: string) =>
  source.match(new RegExp(`<${tag}\\b[^>]*>`, "g")) ?? [];

describe("one slot host", () => {
  it("main's, right's and the bottom's slots are SlotFrames: main's and right's around a WorkspaceSlot, the bottom's around the CLI", () => {
    const workbench = code("src/features/shell/components/workbench.tsx");
    const frames = elements(workbench, "SlotFrame");
    expect(frames).toHaveLength(3);
    expect(frames[0]).toMatch(/\sarea="main"/);
    expect(frames[1]).toMatch(/\sarea=\{RIGHT_AREA\}/);
    expect(frames[2]).toMatch(/\sarea=\{BOTTOM_AREA\}/);
    expect(elements(workbench, "GlobalCli")).toHaveLength(1);
    expect(workbench).toMatch(/<SlotFrame\b[^>]*>\s*<GlobalCli\b[^>]*\/>\s*<\/SlotFrame>/);
    // Main's frame holds its area's WorkspaceSlot, the primary one, and right's frame a second,
    // not primary: the same component, no right-only renderer and no tile host of its own.
    const slots = elements(workbench, "WorkspaceSlot");
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatch(/^<WorkspaceSlot\s+primary\s/);
    expect(slots[1]).not.toMatch(/\sprimary\b/);
    expect(workbench).toMatch(
      /<SlotFrame\s+area="main"[^>]*>\s*<WorkspaceSlot\b[^>]*\/>\s*<\/SlotFrame>/,
    );
    expect(workbench).toMatch(
      /<SlotFrame\s+area=\{RIGHT_AREA\}[\s\S]*?>\s*(?:<RightFullScreen\b[^>]*>\s*)?<WorkspaceSlot\b[^>]*\/>\s*(?:<\/RightFullScreen>\s*)?<\/SlotFrame>/,
    );
    // Right's id is written once, where the right area's actions read it too.
    expect(workbench).not.toMatch(/\barea="right"/);
    expect(code("src/features/shell/lib/right-area.ts")).toMatch(/\bRIGHT_AREA = "right"/);
    // Each area's id is written once: main's on its frame, the bottom's in one constant, beside the
    // column it names, that its frame and the collapse both read. WorkspaceSlot reads the id from
    // its frame.
    expect(workbench.match(/\barea="main"/g)).toHaveLength(1);
    expect(code("src/features/viewer/lib/terminal-column.ts")).toMatch(
      /\bexport const BOTTOM_AREA = "bottom";/,
    );
    expect(workbench).not.toMatch(/\bBOTTOM_AREA = /);
    expect(workbench).not.toMatch(/\barea="bottom"/);
    expect(workbench).not.toMatch(/<(?:TileHostMount|TileHost)\b/);
  });

  it("the CLI draws its tiles through one WorkspaceSlot, the one place TileHostMount mounts", () => {
    const cli = code("src/features/viewer/components/global-cli.tsx");
    const slots = elements(cli, "WorkspaceSlot");
    expect(slots).toHaveLength(1);
    // The primary area unless main's slot holds that; its frame names it, so the CLI names none.
    expect(slots[0]).toMatch(/\sprimary=\{primary\}/);
    expect(cli).not.toMatch(/\barea=|\blandmark=|"area:/);
    expect(cli).not.toMatch(/<TileHostMount\b/);
    expect(elements(code(SLOT), "TileHostMount")).toHaveLength(1);
    // A satellite window is its own window: its one host is TileHostMount with the defaults.
    expect(code("src/shared/windows/satellite-shell.tsx")).toMatch(/<TileHostMount\b/);
    const mounts = sources("src")
      .filter((file) => /<TileHostMount\b/.test(code(file)))
      .filter((file) => !file.startsWith("src/app/mock/"));
    expect(mounts.sort()).toEqual([SLOT, "src/shared/windows/satellite-shell.tsx"].sort());
    // The kit's TileHost is mounted only by TileHostMount (and the mock harnesses).
    const hosts = sources("src")
      .filter((file) => /<TileHost\b/.test(code(file)))
      .filter((file) => !file.startsWith("src/app/mock/"));
    expect(hosts).toEqual(["src/features/shell/components/tile-host-mount.tsx"]);
  });

  it("the frame draws what it is given: no CLI, host, dock or tiling of its own, not even through the kit's barrel", () => {
    expect(code(FRAME)).not.toMatch(/<(?:GlobalCli|WorkspaceSlot|TileHostMount|TileHost)\b/);
    expect(
      imports(FRAME).filter(
        (spec) => TILING.test(spec) || /dock|agents|global-cli|workspace-slot/i.test(spec),
      ),
    ).toEqual([]);
  });

  it("no other component draws a slot's frame or registers an area: main and right reuse these", () => {
    const frames = sources("src").filter((file) =>
      /data-workspace-slot=|· No workspace|<HostBoundary\b/.test(code(file)),
    );
    expect(frames).toEqual([FRAME]);
    // Structurally, too: an area's id reaches WorkspaceSlot only through the frame's context,
    // which the frame keeps to itself, so a forked frame, whatever it marks, can host no area.
    expect(code(FRAME)).toMatch(/^const FrameArea = createContext\b/m);
    expect(code(FRAME)).not.toMatch(/export\s+const\s+FrameArea\b|export\s*\{[^}]*\bFrameArea\b/);
    const providers = sources("src").filter((file) => /\bFrameArea\b/.test(code(file)));
    expect(providers).toEqual([FRAME]);
    const slots = sources("src").filter((file) => /\bregisterSlotArea\(/.test(code(file)));
    expect(slots.sort()).toEqual([SLOT, "src/features/shell/slots/slot-areas.ts"].sort());
  });

  it("nothing offers to open a workspace in main by name: main is where every open lands", () => {
    const offers = sources("src").filter((file) =>
      /\b(?:Open|Move|Show|New workspace) (?:in|to) (?:▸ )?Main\b|Open in ▸|"Main ·/.test(
        code(file),
      ),
    );
    expect(offers).toEqual([]);
  });

  it("the slot code (src/features/shell/slots) imports no tile tree, split or tab module", () => {
    // Only WorkspaceSlot mounts the tile host.
    const mountsHost = (file: string, spec: string) =>
      file === SLOT && spec === "@/features/shell/components/tile-host-mount";
    const offenders = sources("src/features/shell/slots").flatMap((file) =>
      imports(file)
        .filter((spec) => TILING.test(spec) && !mountsHost(file, spec))
        .map((spec) => `${file}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });
});
