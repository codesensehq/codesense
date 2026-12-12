// SPDX-License-Identifier: MIT
import { expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({ resolveAppAction: vi.fn() }));

import {
  appActionTargets,
  registerAppActionTarget,
  registerDriveTarget,
  runAppActionRequest,
  setSessionPaused,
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

it("a settings change reaches every listed open frame of the instance and no other", async () => {
  const { registerAppSettingsTarget, runAppSettingsChange } =
    await import("./use-app-action-bridge");
  const a = vi.fn();
  const b = vi.fn();
  const other = vi.fn();
  const offA = registerAppSettingsTarget("frame-a", a);
  registerAppSettingsTarget("frame-b", b);
  registerAppSettingsTarget("frame-c", other);
  runAppSettingsChange({
    frameIds: ["frame-a", "frame-b", "frame-gone"],
    settings: { sort: "oldest" },
  });
  expect(a).toHaveBeenCalledWith({ sort: "oldest" });
  expect(b).toHaveBeenCalledWith({ sort: "oldest" });
  expect(other).not.toHaveBeenCalled();
  offA();
  runAppSettingsChange({ frameIds: ["frame-a"], settings: { sort: "newest" } });
  expect(a).toHaveBeenCalledTimes(1);
});

it("a drive request reaches the frame's tile driver and answers with what it returned", async () => {
  const { registerDriveTarget } = await import("./use-app-action-bridge");
  const drive = vi.fn().mockResolvedValue({ elements: [{ ref: "e1", role: "button" }] });
  const off = registerDriveTarget("frame-d", drive);
  const resolve = vi.fn().mockResolvedValue(undefined);
  const op = { kind: "snapshot" };
  await runAppActionRequest({ requestId: "r9", frameId: "frame-d", kind: "drive", op }, resolve);
  expect(drive).toHaveBeenCalledWith(op);
  expect(resolve).toHaveBeenCalledWith("r9", true, null, {
    elements: [{ ref: "e1", role: "button" }],
  });
  off();
  await runAppActionRequest({ requestId: "r9", frameId: "frame-d", kind: "drive", op }, resolve);
  expect(resolve).toHaveBeenLastCalledWith(
    "r9",
    false,
    "the tile is not open; it closed or reloaded",
    null,
  );
});

/** A drive op the engine sent for `session`'s agent. */
const driveRequest = (frameId: string, session: string) => ({
  requestId: `r-${session}`,
  frameId,
  kind: "drive" as const,
  op: { kind: "act", action: "type", ref: "e1", text: "hi", event: { by: { session } } },
});

it("pausing one agent stops only its action in flight; resuming lets its next one run", async () => {
  const signals = new Map<string, AbortSignal | undefined>();
  const finish = new Map<string, () => void>();
  const drive = (frame: string) => (_op: Record<string, unknown>, signal?: AbortSignal) => {
    signals.set(frame, signal);
    return new Promise<unknown>((resolve) => finish.set(frame, () => resolve({ status: "ok" })));
  };
  const offA = registerDriveTarget("frame-a", drive("frame-a"));
  const offB = registerDriveTarget("frame-b", drive("frame-b"));
  const resolve = vi.fn().mockResolvedValue(undefined);
  const a = runAppActionRequest(driveRequest("frame-a", "sess-a"), resolve);
  const b = runAppActionRequest(driveRequest("frame-b", "sess-b"), resolve);
  await Promise.resolve();
  setSessionPaused("sess-a", true);
  expect(signals.get("frame-a")!.aborted).toBe(true);
  expect(signals.get("frame-b")!.aborted).toBe(false);
  finish.get("frame-a")!();
  finish.get("frame-b")!();
  await Promise.all([a, b]);
  // Still paused: an op that starts now starts aborted.
  const again = runAppActionRequest(driveRequest("frame-a", "sess-a"), resolve);
  await Promise.resolve();
  expect(signals.get("frame-a")!.aborted).toBe(true);
  finish.get("frame-a")!();
  await again;
  setSessionPaused("sess-a", false);
  const resumed = runAppActionRequest(driveRequest("frame-a", "sess-a"), resolve);
  await Promise.resolve();
  expect(signals.get("frame-a")!.aborted).toBe(false);
  finish.get("frame-a")!();
  await resumed;
  offA();
  offB();
});
