// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { canonicalItemKey, itemKeyForTile } from "@/shared/windows/item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import { resetTileOwnersForTests, TILE_OWNER_GATE } from "@/shared/windows/tile-body-owner";

import {
  bringHere,
  ShowingElsewhereBody,
  ShownElsewhere,
  type BringOutcome,
  type ShowingElsewhereSeams,
} from "./showing-elsewhere";

const KEY = "doc:acme:core/dashboards/pipeline.html";

/** Seams whose calls land in one list, in order. */
function seams(outcome: BringOutcome) {
  const calls: string[] = [];
  const s = {
    bringBody: vi.fn<ShowingElsewhereSeams["bringBody"]>(async (key) => {
      calls.push(`bringBody ${key}`);
      return outcome;
    }),
    placeHere: vi.fn<ShowingElsewhereSeams["placeHere"]>((key) => void calls.push(`place ${key}`)),
    goToWindow: vi.fn<ShowingElsewhereSeams["goToWindow"]>(
      (_key, label) => void calls.push(`goTo ${label}`),
    ),
    windowNumberOf: vi.fn<ShowingElsewhereSeams["windowNumberOf"]>(async () => 2),
  };
  return { s, calls };
}

/** The registry's owner map with each tile in `bodies` (tile key → window label) held there. */
function setTileOwners(bodies: Record<string, string>) {
  const keyOf = (tile: string) => canonicalItemKey(itemKeyForTile(tile, new Map())!);
  applyOwnerMap(Object.fromEntries(Object.entries(bodies).map(([t, l]) => [keyOf(t), l])));
}

afterEach(() => {
  resetOwnerMapForTests();
  resetTileOwnersForTests();
});

describe("bringHere", () => {
  it.each<BringOutcome>(["committed", "already-here"])(
    "moves the live body first, then places the tile here on %s",
    async (outcome) => {
      const { s, calls } = seams(outcome);
      expect(await bringHere(KEY, "sat-1", s)).toBe(outcome);
      expect(calls).toEqual([`bringBody ${KEY}`, `place ${KEY}`]);
      expect(s.goToWindow).not.toHaveBeenCalled();
    },
  );

  it("goes to the window on a refusal and leaves the group file alone", async () => {
    const { s, calls } = seams("refused");
    await bringHere(KEY, "sat-1", s);
    expect(calls).toEqual([`bringBody ${KEY}`, "goTo sat-1"]);
    expect(s.placeHere).not.toHaveBeenCalled();
  });

  it("does nothing more while the body is locked", async () => {
    const { s, calls } = seams("locked");
    await bringHere(KEY, "sat-1", s);
    expect(calls).toEqual([`bringBody ${KEY}`]);
  });
});

describe("ShowingElsewhereBody", () => {
  it("names the window holding the body", async () => {
    const { s } = seams("refused");
    render(<ShowingElsewhereBody tileKey={KEY} owner="sat-1" seams={s} />);
    expect(await screen.findByText("Showing in window 2")).toBeInTheDocument();
    expect(s.windowNumberOf).toHaveBeenCalledWith("sat-1");
    fireEvent.click(screen.getByRole("button", { name: "Go to window" }));
    expect(s.goToWindow).toHaveBeenCalledWith(KEY, "sat-1");
  });

  it("names the window by number, or another window when it has no number", async () => {
    const { s } = seams("refused");
    s.windowNumberOf.mockImplementation(async () => 3);
    const { unmount } = render(<ShowingElsewhereBody tileKey={KEY} owner="sat-2" seams={s} />);
    expect(await screen.findByText("Showing in window 3")).toBeInTheDocument();
    unmount();

    s.windowNumberOf.mockImplementation(async () => null);
    render(<ShowingElsewhereBody tileKey={KEY} owner="sat-2" seams={s} />);
    expect(await screen.findByText("Showing in another window")).toBeInTheDocument();
  });

  it("runs Bring here through the seams", async () => {
    const { s, calls } = seams("committed");
    render(<ShowingElsewhereBody tileKey={KEY} owner="sat-1" seams={s} />);
    fireEvent.click(screen.getByRole("button", { name: "Bring here" }));
    await waitFor(() => expect(calls).toEqual([`bringBody ${KEY}`, `place ${KEY}`]));
  });
});

describe("the tile-owner gate", () => {
  it("owns every tile no other window holds, and names only the keys whose owner changed", () => {
    const changed = vi.fn<(keys: readonly string[]) => void>();
    const stop = TILE_OWNER_GATE.subscribe(changed);
    expect(TILE_OWNER_GATE.owns(KEY)).toBe(true);

    setTileOwners({ [KEY]: "sat-1" });
    expect(TILE_OWNER_GATE.owns(KEY)).toBe(false);
    expect(TILE_OWNER_GATE.owns("doc:acme:core/kept.md")).toBe(true);
    expect(changed).toHaveBeenLastCalledWith([KEY]);

    setTileOwners({ [KEY]: "sat-1" });
    expect(changed).toHaveBeenCalledTimes(1);

    setTileOwners({});
    expect(TILE_OWNER_GATE.owns(KEY)).toBe(true);
    expect(changed).toHaveBeenLastCalledWith([KEY]);
    stop();
  });
});

describe("ShownElsewhere", () => {
  it("draws the surface only while another window holds the tile", async () => {
    render(<ShownElsewhere tileKey={KEY} />);
    expect(screen.queryByRole("button", { name: "Bring here" })).toBeNull();
    act(() => setTileOwners({ [KEY]: "sat-1" }));
    expect(screen.getByRole("button", { name: "Bring here" })).toBeInTheDocument();
    act(() => setTileOwners({}));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Bring here" })).toBeNull());
  });
});
