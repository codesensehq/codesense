// SPDX-License-Identifier: MIT
/**
 * Tile bodies follow the window that shows them: what counts as visible here (the window's
 * slice `shown`, the cell's active tab), the claim a window makes for a tile it shows and does
 * not own, what it draws meanwhile, and the owner's report that a claimed body can move.
 */
import { act, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mainSlice, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import { createTileClaims } from "@/shared/windows/tile-claims";
import type { ClaimEnd, WindowSlice } from "@/shared/windows/window-slice";
import { resetWindowShownForTests, WINDOW_SHOWN } from "@/shared/windows/window-shown";

import {
  TileHost,
  type CellTabs,
  type TileBodyContext,
  type TileHostHandle,
  type TileOwnerGate,
} from "./tile-host";
import { bodyCounts, FakeBody, row } from "./tile-host.test-util";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("./tile-host.test-util")).resizableMock,
);

const counts = bodyCounts();
const renderBody = (key: string, context: TileBodyContext) => (
  <FakeBody tileKey={key} context={context} counts={counts} />
);

let version = 0;
/** Offers `main` its next slice, as the registry pushes it. */
const slice = (shown: boolean, claimed: string[] = []) =>
  act(() => {
    const next: WindowSlice = {
      label: "main",
      kind: "main",
      number: 1,
      version: ++version,
      layoutRef: null,
      items: [],
      pending: false,
      owners: {},
      shown,
      claimed,
    };
    mainSlice.offer(next);
  });

function mount(keys: string[], tabs?: ReadonlyMap<string, CellTabs>) {
  const handle = createRef<TileHostHandle>();
  render(
    <TileHost
      node={row(...keys)}
      renderBody={renderBody}
      onSizesCommit={() => {}}
      windowShown={WINDOW_SHOWN}
      cellTabs={tabs}
      handleRef={handle}
      renderProbe={counts.probe}
    />,
  );
  return handle.current!;
}

afterEach(() => {
  resetOwnerMapForTests();
  resetWindowShownForTests();
  counts.reset();
});

describe("what counts as visible", () => {
  const tabs = new Map<string, CellTabs>([["a", { keys: ["a", "a2"], active: "a" }]]);

  it("is the active tab of a shown cell while the slice says shown, minimized too", () => {
    const host = mount(["a", "b"], tabs);
    slice(true);
    expect(host.isBodyVisible("a")).toBe(true);
    expect(host.isBodyVisible("b")).toBe(true);
  });

  it("is false for a background tab", () => {
    const host = mount(["a"], tabs);
    expect(host.isBodyVisible("a2")).toBe(false);
  });

  it("is false for every tile while the app hides the window, and back once it shows it", () => {
    const host = mount(["a", "b"], tabs);
    slice(false);
    expect(host.isBodyVisible("a")).toBe(false);
    expect(host.isBodyVisible("b")).toBe(false);
    slice(true);
    expect(host.isBodyVisible("a")).toBe(true);
  });

  it("a visibilitychange alone changes nothing", () => {
    const host = mount(["a"], tabs);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(host.isBodyVisible("a")).toBe(true);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });

  it("a shown change re-renders no tile", () => {
    mount(["a", "b"], tabs);
    counts.reset();
    slice(false);
    slice(true);
    expect(counts.renders).toEqual({});
  });
});

/** A gate over `createTileClaims`: `elsewhere` tiles are held by another window until a claim
 *  commits; each claim waits on the test's answer. */
function claimGate(elsewhere: string[]) {
  const held = new Set(elsewhere);
  const listeners = new Set<(keys: readonly string[]) => void>();
  const tell = (keys: readonly string[]) => listeners.forEach((l) => l(keys));
  const asked: string[] = [];
  const answers = new Map<string, (end: ClaimEnd) => void>();
  const withdrawn: string[] = [];
  const claims = createTileClaims({
    owns: (tile) => !held.has(tile),
    tell,
    claim: (tile) => {
      asked.push(tile);
      return new Promise<ClaimEnd>((resolve) => answers.set(tile, resolve));
    },
    withdraw: async (tile) => {
      withdrawn.push(tile);
    },
  });
  const gate: TileOwnerGate = {
    owns: (tile) => !held.has(tile),
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    claiming: claims.claiming,
    visible: claims.visible,
  };
  return {
    gate,
    asked,
    withdrawn,
    /** Another window takes `tile`'s body, as its Bring here would. */
    take(tile: string) {
      act(() => {
        held.add(tile);
        claims.ownersChanged([tile]);
        tell([tile]);
      });
    },
    /** The claim of `tile` ends `end`; a commit hands the body here, as the owner map would. */
    async answer(tile: string, end: ClaimEnd) {
      await act(async () => {
        answers.get(tile)!(end);
        await Promise.resolve();
        if (end.status === "committed") {
          held.delete(tile);
          claims.ownersChanged([tile]);
          tell([tile]);
        }
      });
    },
  };
}

const flush = () => act(async () => {});

function mountWith(
  gate: TileOwnerGate,
  keys: string[],
  opts: { tabs?: ReadonlyMap<string, CellTabs>; pins?: ReadonlySet<string>; pane?: string } = {},
) {
  const view = render(
    <TileHost
      node={row(...keys)}
      renderBody={renderBody}
      onSizesCommit={() => {}}
      windowShown={WINDOW_SHOWN}
      cellTabs={opts.tabs}
      pins={opts.pins}
      paneKey={opts.pane ?? null}
      paneSlot={opts.pane ? document.createElement("div") : null}
      ownerGate={gate}
      renderSurface={(key) => <button data-bring={key}>Bring here</button>}
      renderProbe={counts.probe}
    />,
  );
  return view.container;
}

const surface = (root: HTMLElement, key: string) =>
  root.querySelector(`[data-tile-surface="${key}"]`);

describe("a tile shown here whose body another window holds", () => {
  it("is claimed once when it becomes visible, and an owned one never", async () => {
    const claims = claimGate(["b"]);
    mountWith(claims.gate, ["a", "b"]);
    await flush();
    expect(claims.asked).toEqual(["b"]);
    slice(true);
    await flush();
    expect(claims.asked).toEqual(["b"]);
  });

  it("draws its skeleton only while the claim is in flight", async () => {
    const claims = claimGate(["b"]);
    const root = mountWith(claims.gate, ["a", "b"]);
    await flush();
    expect(surface(root, "b")).toBeNull();
    expect(root.querySelectorAll("[data-tile-held]")).toHaveLength(1);
  });

  it("mounts the body once a claim commits", async () => {
    const claims = claimGate(["b"]);
    const root = mountWith(claims.gate, ["a", "b"]);
    await flush();
    await claims.answer("b", { status: "committed" });
    expect(root.querySelectorAll("[data-tile-held]")).toHaveLength(0);
    expect(counts.mounts.b).toBe(1);
  });

  it("draws the giver's surface, Bring here included, once a claim is pending or refused", async () => {
    for (const end of [
      { status: "pending", reason: "held" },
      { status: "pending", reason: "dirty" },
      { status: "refused", reason: "remote_terminal" },
    ] as ClaimEnd[]) {
      const claims = claimGate(["b"]);
      const root = mountWith(claims.gate, ["a", "b"]);
      await flush();
      await claims.answer("b", end);
      expect(surface(root, "b")?.querySelector("[data-bring]")).not.toBeNull();
      expect(counts.mounts.b ?? 0).toBe(0);
      document.body.innerHTML = "";
      counts.reset();
    }
  });

  it("withdraws the claim when the tile stops being visible, and the window's hide counts", async () => {
    const claims = claimGate(["b"]);
    mountWith(claims.gate, ["a", "b"]);
    await flush();
    await claims.answer("b", { status: "pending", reason: "visible" });
    slice(false);
    await flush();
    expect(claims.withdrawn).toEqual(["b"]);
    slice(true);
    await flush();
    expect(claims.asked).toEqual(["b", "b"]);
  });

  it("withdraws again a claim whose withdraw reached the host before it booked", async () => {
    const claims = claimGate(["b"]);
    mountWith(claims.gate, ["a", "b"]);
    await flush();
    slice(false);
    await flush();
    // The first withdraw found nothing booked; the claim then books pending.
    expect(claims.withdrawn).toEqual(["b"]);
    await claims.answer("b", { status: "pending", reason: "visible" });
    expect(claims.withdrawn).toEqual(["b", "b"]);
  });

  it("leaves a claim ended pending alone when a newer claim followed its withdraw", async () => {
    const claims = claimGate(["b"]);
    mountWith(claims.gate, ["a", "b"]);
    await flush();
    slice(false);
    await flush();
    slice(true);
    await flush();
    await claims.answer("b", { status: "pending", reason: "visible" });
    expect(claims.withdrawn).toEqual(["b"]);
  });

  it("a background tab raises no claim until it is the active one", async () => {
    const claims = claimGate(["a2"]);
    const host = (active: string) => (
      <TileHost
        node={row("a")}
        renderBody={renderBody}
        onSizesCommit={() => {}}
        windowShown={WINDOW_SHOWN}
        cellTabs={new Map([["a", { keys: ["a", "a2"], active }]])}
        ownerGate={claims.gate}
        renderSurface={(key) => <button data-bring={key}>Bring here</button>}
        renderProbe={counts.probe}
      />
    );
    const view = render(host("a"));
    await flush();
    expect(claims.asked).toEqual([]);
    view.rerender(host("a2"));
    await flush();
    expect(claims.asked).toEqual(["a2"]);
  });

  it("a pin, in the tree or the pane, raises no claim", async () => {
    const claims = claimGate(["p"]);
    mountWith(claims.gate, ["a", "p"], { pins: new Set(["p"]), pane: "p" });
    await flush();
    expect(claims.asked).toEqual([]);
  });
});

describe("what a claim re-renders", () => {
  it("in the claimer, only the claimed tile", async () => {
    const claims = claimGate(["b"]);
    mountWith(claims.gate, ["a", "b"]);
    await flush();
    counts.reset();
    await claims.answer("b", { status: "committed" });
    expect(counts.mounts.b).toBe(1);
    expect(Object.keys(counts.renders)).toEqual(["b"]);
  });

  it("in the giver, only the claimed tile", async () => {
    const claims = claimGate([]);
    mountWith(claims.gate, ["a", "b"]);
    await flush();
    counts.reset();
    claims.take("b");
    await flush();
    expect(Object.keys(counts.renders)).toEqual(["b"]);
  });

  it("a change to the claimed set re-renders no tile", async () => {
    const claims = claimGate([]);
    mountWith(claims.gate, ["a", "b"]);
    await flush();
    counts.reset();
    slice(true, ["b"]);
    slice(true, []);
    expect(counts.renders).toEqual({});
  });
});

describe("a body another window took while this one showed it", () => {
  it("is claimed back, and the claim waits while the taker shows it", async () => {
    const claims = claimGate([]);
    mountWith(claims.gate, ["a"]);
    await flush();
    expect(claims.asked).toEqual([]);
    claims.take("a");
    await flush();
    expect(claims.asked).toEqual(["a"]);
  });
});
