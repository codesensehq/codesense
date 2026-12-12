// SPDX-License-Identifier: MIT
/**
 * Every window area is the same code: `WorkspaceSlot`, its frame (`slot-frame.tsx`) and the area
 * registry (`slot-areas.ts`) name no area, an area's id appears only where it mounts, a
 * registration carries only its declared fields, and the tiling code knows nothing of areas. The
 * checks run on fixtures first, so a guard that stops catching a lookup table, a switch, an
 * `.includes` or an undeclared field fails here.
 */
import { existsSync, readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../..");
const SLOT = "src/features/shell/slots/workspace-slot.tsx";
const AREAS = "src/features/shell/slots/slot-areas.ts";
const FRAME = "src/features/shell/slots/slot-frame.tsx";
const AREA_STATE = "src/features/shell/slots/use-area-state.ts";
const AREAS_TEST = "src/features/shell/slots/workspace-slot.areas.test.tsx";
const SWITCHER = "src/features/viewer/components/workspace-switcher.tsx";
const SWITCHER_TILE = "src/features/viewer/lib/switcher-tile.ts";
const SWITCHER_OPENER = "src/features/viewer/lib/area-switcher-opener.ts";
const FIELDS = ["id", "landmark", "primary", "reveal"];

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const strip = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const files = (dir: string, test = false) =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && (test || !/\.test\.tsx?$/.test(file)))
    .map((file) => `${dir}/${file}`);

/** Every area id the window mounts (`area="…"`), and the places named for later ones. */
const areaIds = () => {
  const mounted = files("src").flatMap((file) =>
    [...strip(read(file)).matchAll(/\barea="([^"]+)"/g)].map((m) => m[1]!),
  );
  return [...new Set(["main", "bottom", "right", "test-fourth", ...mounted])];
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

/** Where `source` names an area: as a string, a `case`, or an object key (a lookup table). */
function areaNames(source: string, ids: readonly string[]): string[] {
  const code = strip(source);
  return ids.flatMap((id) => {
    const quoted = new RegExp(`(["'\`])${escape(id)}\\1`, "g");
    const key = new RegExp(`(?:^|[{,\\s])${escape(id)}\\s*:(?!:)`, "gm");
    return [...code.matchAll(quoted), ...code.matchAll(key)].map((m) => `${id}: ${m[0].trim()}`);
  });
}

/** The fields of every `registerSlotArea({…})` call, and of the `SlotArea` interface, that are
 *  not declared. */
function undeclaredFields(source: string): string[] {
  const code = strip(source);
  const literals = [...code.matchAll(/registerSlotArea\(\s*\{([^}]*)\}/g)].map((m) => m[1]!);
  const iface = code.match(/interface SlotArea\s*\{([^}]*)\}/)?.[1];
  const keysOf = (body: string) =>
    body
      .split(/[,;\n]/)
      .map((part) => part.trim().match(/^(?:readonly\s+)?(\w+)\??(?:\s*:|$)/)?.[1])
      .filter((key): key is string => !!key);
  return [...literals, ...(iface ? [iface] : [])]
    .flatMap(keysOf)
    .filter((key) => !FIELDS.includes(key));
}

describe("the area guard catches", () => {
  const ids = ["main", "bottom", "right", "test-fourth"];
  it("a lookup table keyed by area", () => {
    expect(areaNames(`const LABEL = { main: "M", bottom: "B" };`, ids)).not.toEqual([]);
  });
  it("a switch on the area", () => {
    expect(areaNames(`switch (area) { case "right": return 1; }`, ids)).not.toEqual([]);
  });
  it("an .includes over area ids", () => {
    expect(areaNames(`if (["test-fourth"].includes(area)) edge = false;`, ids)).not.toEqual([]);
  });
  it("a comparison with an area id", () => {
    expect(areaNames("const isBottom = area === `bottom`;", ids)).not.toEqual([]);
  });
  it("an undeclared registration field, in a call or the interface", () => {
    expect(
      undeclaredFields(`registerSlotArea({ id: area, primary, landmark, label: "x" });`),
    ).toEqual(["label"]);
    expect(
      undeclaredFields(`interface SlotArea { id: string; primary: boolean; edge?: boolean }`),
    ).toEqual(["edge"]);
  });
  it("and passes code that names no area", () => {
    expect(areaNames(`const role = primary ? undefined : "region";`, ids)).toEqual([]);
    expect(undeclaredFields(`registerSlotArea({ id: area, primary, landmark })`)).toEqual([]);
  });
});

describe("every area is the same code", () => {
  it("finds the area files", () => {
    expect(existsSync(join(ROOT, SLOT))).toBe(true);
    expect(existsSync(join(ROOT, AREAS))).toBe(true);
    expect(existsSync(join(ROOT, FRAME))).toBe(true);
    expect(read(SLOT)).toMatch(/export function WorkspaceSlot\b/);
  });

  it("WorkspaceSlot, its frame, the area registry and the area state hook name no area", () => {
    const ids = areaIds();
    expect(ids).toContain("bottom");
    expect([SLOT, FRAME, AREAS, AREA_STATE].flatMap((file) => areaNames(read(file), ids))).toEqual(
      [],
    );
  });

  it("the first-launch defaults' applier names no area and no workspace", () => {
    const applier = strip(read("src/features/shell/slots/slot-defaults.ts"));
    expect(areaNames(applier, areaIds())).toEqual([]);
    expect(applier).not.toMatch(/foreman|RIGHT_AREA/i);
    expect(applier).toMatch(/\bplaceInArea\(/);
  });

  it("the workspace ▾, its tile rule and its ⌘K seam name no area", () => {
    const ids = areaIds();
    expect(
      [SWITCHER, SWITCHER_TILE, SWITCHER_OPENER].flatMap((file) => areaNames(read(file), ids)),
    ).toEqual([]);
  });

  it("nothing draws or imports a slot label", () => {
    expect(existsSync(join(ROOT, "src/features/viewer/components/slot-label.tsx"))).toBe(false);
    const offenders = files("src").filter((file) =>
      /slot-label|\bSlotLabel\b|data-slot-label/.test(strip(read(file))),
    );
    expect(offenders).toEqual([]);
  });

  it("an area reads the viewer store only through the area state hook", () => {
    // Slots-folder code that is not an area's state, each with why it reads the store.
    const notAreaState: Record<string, string> = {
      [AREAS]: "binds, opens and closes workspace scopes for an area: the store's own actions",
      "src/features/shell/slots/dock-slot-host.tsx": "the side dock's width and collapse, no area",
      "src/features/shell/slots/file-nav-slot-host.tsx":
        "the file nav's collapse per team, no area",
      "src/features/shell/slots/reveal-slot.ts": "reveals the legacy right pane and nav, no area",
      "src/features/shell/slots/pane-workspaces.ts":
        "an agent's pane_open and pane_close: shows or hides the pane (layout mode) and reads a bound workspace's id, no area state",
    };
    const viewerStore = /from\s+"[^"]*\/viewer-store"/;
    expect(viewerStore.test(`import { useViewerStore } from "@/shared/stores/viewer-store";`)).toBe(
      true,
    );
    expect(strip(read(AREA_STATE))).toMatch(viewerStore);
    const readers = files("src/features/shell/slots").filter(
      (file) => file !== AREA_STATE && viewerStore.test(strip(read(file))),
    );
    expect(readers.filter((file) => !notAreaState[file])).toEqual([]);
    expect([SLOT, FRAME].filter((file) => notAreaState[file])).toEqual([]);
  });

  it("right mounts the same WorkspaceSlot in its own frame, with no right-only renderer", () => {
    const workbench = strip(read("src/features/shell/components/workbench.tsx"));
    expect(workbench).toMatch(
      /<SlotFrame\s+area=\{RIGHT_AREA\}[\s\S]*?>\s*(?:<RightFullScreen\b[^>]*>\s*)?<WorkspaceSlot\s+teamKey=\{cliTeam\}[^>]*\/>\s*(?:<\/RightFullScreen>\s*)?<\/SlotFrame>/,
    );
    const rightOnly = files("src").filter((file) =>
      /<TileHost(?:Mount)?\b[^>]*\b(?:right|RIGHT_AREA)\b/.test(strip(read(file))),
    );
    expect(rightOnly).toEqual([]);
  });

  it("an area is registered with only its declared fields", () => {
    const sources = files("src").filter((file) =>
      /registerSlotArea|interface SlotArea/.test(read(file)),
    );
    expect(sources).toContain(AREAS);
    expect(sources.flatMap((file) => undeclaredFields(read(file)))).toEqual([]);
  });

  it("the test-only area appears only in its test", () => {
    const named = files("src", true).filter(
      (file) =>
        !file.endsWith("workspace-slot.guard.test.ts") && read(file).includes("test-fourth"),
    );
    expect(named).toEqual([AREAS_TEST]);
  });

  it("the tiling code knows nothing of areas", () => {
    const tiling = [
      ...files("src/shared/tiling"),
      ...files("src/features/viewer/lib").filter((file) => /\/tile-[^/]+$/.test(file)),
      "src/features/shell/components/tile-host-mount.tsx",
    ];
    expect(tiling).toContain("src/features/viewer/lib/tile-scope.ts");
    const offenders = tiling.filter((file) =>
      /from\s+"[^"]*(?:slot-areas|workspace-slot)"|\bSlotArea\b/.test(strip(read(file))),
    );
    expect(offenders).toEqual([]);
  });
});
