// SPDX-License-Identifier: MIT
// `codesense.app.onAction`: the page side of `tile_act`. The host posts `codesense:app-action`
// and the page answers `codesense:app-action-result` with its handler's outcome.
import { afterEach, expect, it, vi } from "vitest";
import { loadShim } from "../../../../tests/support/page-shim";

afterEach(() => vi.useRealTimers());

// One page runtime for the file: each load adds its own window listener.
const shim = loadShim();
const app = shim.codesense.app as {
  onAction: (
    name: string,
    handler: (args: Record<string, unknown>, context: { action: string }) => unknown,
  ) => () => void;
};
const { deliver, posted } = shim;
const results = (...ids: number[]) =>
  posted.filter((m) => m.type === "codesense:app-action-result" && ids.includes(m.id as number));

it("runs the handler with the args and the action, then answers ok with the page token", async () => {
  const handler = vi.fn();
  app.onAction("fixture.filter", handler);
  deliver({ type: "codesense:app-action", id: 1, action: "fixture.filter", args: { query: "x" } });
  await vi.waitFor(() => expect(results(1)).toHaveLength(1));
  expect(handler).toHaveBeenCalledWith({ query: "x" }, { action: "fixture.filter" });
  expect(results(1)[0]).toMatchObject({ id: 1, ok: true, token: "shim-test" });
});

it("refuses an action with no handler, and one whose handler throws, with the reason", async () => {
  app.onAction("fixture.fail", () => {
    throw new Error("nothing to open");
  });
  deliver({ type: "codesense:app-action", id: 2, action: "fixture.other", args: {} });
  deliver({ type: "codesense:app-action", id: 3, action: "fixture.fail", args: {} });
  await vi.waitFor(() => expect(results(2, 3)).toHaveLength(2));
  expect(results(2, 3)).toEqual([
    expect.objectContaining({ id: 2, ok: false, error: "this tile does not handle fixture.other" }),
    expect.objectContaining({ id: 3, ok: false, error: "nothing to open" }),
  ]);
});

it("refuses a handler that takes more than 5 s with timeout", async () => {
  vi.useFakeTimers();
  app.onAction("fixture.slow", () => new Promise(() => {}));
  deliver({ type: "codesense:app-action", id: 7, action: "fixture.slow", args: {} });
  await vi.advanceTimersByTimeAsync(4_999);
  expect(results(7)).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(results(7)).toEqual([expect.objectContaining({ id: 7, ok: false, error: "timeout" })]);
});

it("unregisters, and leaves a newer handler for the same name in place", async () => {
  const first = vi.fn();
  const second = vi.fn();
  const offFirst = app.onAction("fixture.open", first);
  app.onAction("fixture.open", second);
  offFirst();
  deliver({ type: "codesense:app-action", id: 9, action: "fixture.open", args: {} });
  await vi.waitFor(() => expect(results(9)).toHaveLength(1));
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalled();
});

it("app.settings and setSettings call their verbs; onSettings hears each change until removed", async () => {
  const settingsApi = shim.codesense.app as {
    settings: () => Promise<unknown>;
    setSettings: (patch: Record<string, unknown>) => Promise<unknown>;
    onSettings: (cb: (settings: Record<string, unknown>) => void) => () => void;
  };
  const invoke = vi.fn().mockResolvedValue({ status: "ok", settings: {} });
  shim.codesense.invoke = invoke;
  void settingsApi.settings();
  void settingsApi.setSettings({ label: "unread" });
  expect(invoke.mock.calls).toEqual([
    ["app.settings", {}],
    ["app.setSettings", { patch: { label: "unread" } }],
  ]);
  const heard = vi.fn();
  const off = settingsApi.onSettings(heard);
  deliver({ type: "codesense:app-settings", settings: { label: "unread", refreshSeconds: 60 } });
  expect(heard).toHaveBeenCalledWith({ label: "unread", refreshSeconds: 60 });
  off();
  deliver({ type: "codesense:app-settings", settings: { label: "sent" } });
  expect(heard).toHaveBeenCalledTimes(1);
});

it("calls only a handler registered under a string name: a non-string or prototype name is refused", async () => {
  deliver({ type: "codesense:app-action", id: 40, action: { toString: () => "x" }, args: {} });
  deliver({ type: "codesense:app-action", id: 41, action: "constructor", args: {} });
  deliver({ type: "codesense:app-action", id: 42, action: "__proto__", args: {} });
  await vi.waitFor(() => expect(results(40, 41, 42)).toHaveLength(3));
  for (const result of results(40, 41, 42)) {
    expect(result).toMatchObject({ ok: false });
    expect(String(result.error)).toMatch(/^this tile does not handle /);
  }
});
