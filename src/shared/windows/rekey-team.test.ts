// SPDX-License-Identifier: MIT
/** A team rename rekeys the registry's satellite items before `main`'s own. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const order: string[] = [];
const rekeyTeam = vi.fn(() => {
  order.push("rekeyTeam");
});

vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: { getState: () => ({ rekeyTeam }) },
}));

vi.mock("@/tauri/commands", () => ({
  windowGetSlice: vi.fn(),
  windowRekeyTeam: vi.fn(),
  windowFocusOwner: vi.fn(),
}));

let main = true;
vi.mock("@/shared/lib/current-window", async (orig) => ({
  ...(await orig<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => main,
}));

import * as commands from "@/tauri/commands";
import { logger } from "@/shared/lib/logger";

import { canonicalItemKey, itemKeyForTab } from "./item-key";
import { ownerOfItem, resetOwnerMapForTests } from "./owner-map";
import { rekeyTeamEverywhere } from "./rekey-team";
import type { WindowSlice } from "./window-slice";

const rekeyCall = commands.windowRekeyTeam as ReturnType<typeof vi.fn>;
const warns = vi.spyOn(logger, "warn").mockImplementation(() => {});

const NEW_PATH = "/root/acme/new/content/a.md";
const NEW_KEY = itemKeyForTab("acme:new", { path: NEW_PATH });

function slice(version: number, owners: Record<string, string>): WindowSlice {
  return {
    label: "main",
    kind: "main",
    number: 1,
    version,
    layoutRef: null,
    items: [],
    pending: false,
    owners,
  };
}

beforeEach(() => {
  main = true;
  order.length = 0;
  resetOwnerMapForTests();
  rekeyTeam.mockClear();
  warns.mockClear();
  rekeyCall.mockReset().mockImplementation(async () => {
    order.push("registry");
    return slice(5, { [canonicalItemKey(NEW_KEY)]: "pane-1" });
  });
});

afterEach(() => vi.useRealTimers());

describe("rekeyTeamEverywhere @P1", () => {
  it("in main, the registry rekeys first, with team keys and names", async () => {
    await rekeyTeamEverywhere("acme", "old", "new");
    expect(rekeyCall).toHaveBeenCalledWith("acme:old", "acme:new", "old", "new");
    expect(order).toEqual(["registry", "rekeyTeam"]);
    expect(rekeyTeam).toHaveBeenCalledWith("acme", "old", "new");
  });

  it("the owner map holds the new key before rekeyTeam runs", async () => {
    let ownerAtRekey = "";
    rekeyTeam.mockImplementationOnce(() => {
      ownerAtRekey = ownerOfItem(NEW_KEY);
    });
    await rekeyTeamEverywhere("acme", "old", "new");
    expect(ownerAtRekey).toBe("pane-1");
  });

  it("a slow registry call is awaited before rekeyTeam", async () => {
    let resolve!: (s: WindowSlice) => void;
    rekeyCall.mockReturnValueOnce(new Promise<WindowSlice>((r) => (resolve = r)));
    const done = rekeyTeamEverywhere("acme", "old", "new");
    await Promise.resolve();
    expect(rekeyTeam).not.toHaveBeenCalled();
    resolve(slice(5, {}));
    await done;
    expect(rekeyTeam).toHaveBeenCalledTimes(1);
  });

  it("a failed registry call is logged and main still rekeys", async () => {
    rekeyCall.mockRejectedValueOnce(new Error("write failed"));
    await rekeyTeamEverywhere("acme", "old", "new");
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("write failed"));
    expect(rekeyTeam).toHaveBeenCalledTimes(1);
  });

  it("a satellite makes no registry call and rekeys its own state", async () => {
    main = false;
    await rekeyTeamEverywhere("acme", "old", "new");
    expect(rekeyCall).not.toHaveBeenCalled();
    expect(rekeyTeam).toHaveBeenCalledTimes(1);
  });

  it("runs the before-main step after the registry and before rekeyTeam", async () => {
    await rekeyTeamEverywhere("acme", "old", "new", () => order.push("before"));
    expect(order).toEqual(["registry", "before", "rekeyTeam"]);
  });
});
