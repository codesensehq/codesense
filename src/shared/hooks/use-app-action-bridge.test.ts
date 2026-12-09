// SPDX-License-Identifier: MIT
import { expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({ resolveAppAction: vi.fn() }));

import {
  appActionTargets,
  registerAppActionTarget,
  runAppActionRequest,
} from "./use-app-action-bridge";

const request = (frameId: string) => ({
  requestId: "r1",
  frameId,
  action: "fixture.filter",
  args: { query: "x" },
});

it("delivers to the tile registered under the frame id and answers ok", async () => {
  const deliver = vi.fn().mockResolvedValue(undefined);
  const off = registerAppActionTarget("frame-1", deliver);
  const resolve = vi.fn().mockResolvedValue(undefined);
  await runAppActionRequest(request("frame-1"), resolve);
  expect(deliver).toHaveBeenCalledWith("fixture.filter", { query: "x" });
  expect(resolve).toHaveBeenCalledWith("r1", true, null);
  off();
  expect(appActionTargets()).not.toContain("frame-1");
});

it("answers with the tile's refusal, and refuses a frame that is not open", async () => {
  const off = registerAppActionTarget("frame-2", () => Promise.reject(new Error("timeout")));
  const resolve = vi.fn().mockResolvedValue(undefined);
  await runAppActionRequest(request("frame-2"), resolve);
  expect(resolve).toHaveBeenLastCalledWith("r1", false, "timeout");
  off();
  await runAppActionRequest(request("frame-2"), resolve);
  expect(resolve).toHaveBeenLastCalledWith(
    "r1",
    false,
    "the tile is not open; it closed or reloaded",
  );
});

it("an older registration's unregister leaves a reload's newer one in place", () => {
  const offOld = registerAppActionTarget("frame-3", vi.fn());
  const offNew = registerAppActionTarget("frame-3", vi.fn());
  offOld();
  expect(appActionTargets()).toContain("frame-3");
  offNew();
  expect(appActionTargets()).not.toContain("frame-3");
});
