// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  handler: null as null | ((e: unknown) => void),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: async (_e: string, _s: string, h: (e: unknown) => void) => {
    tauri.handler = h;
    return () => {};
  },
}));

import { faviconHostOf, stopFavicons, useFavicon, useFavicons } from "./favicon";

describe("favicons", () => {
  beforeEach(() => {
    tauri.invoke.mockReset();
    useFavicons.setState({ icons: {} });
  });
  afterEach(() => stopFavicons());

  it("names the host of web pages only", () => {
    expect(faviconHostOf("https://Example.com/x")).toBe("example.com");
    expect(faviconHostOf("file:///etc/hosts")).toBeNull();
    expect(faviconHostOf("")).toBeNull();
    expect(faviconHostOf("nope")).toBeNull();
  });

  it("is null until known, reads a kept icon once, then follows browser:favicon", async () => {
    tauri.invoke.mockResolvedValue("data:image/png;base64,AAA");
    const { result } = renderHook(() => useFavicon("kept.test"));
    await waitFor(() => expect(result.current).toBe("data:image/png;base64,AAA"));
    expect(tauri.invoke).toHaveBeenCalledWith("browser_favicon", { host: "kept.test" });
    act(() =>
      tauri.handler?.({ payload: { host: "kept.test", dataUrl: "data:image/png;base64,BBB" } }),
    );
    expect(result.current).toBe("data:image/png;base64,BBB");
  });

  it("stays null with no host or no icon kept", async () => {
    tauri.invoke.mockResolvedValue(null);
    const none = renderHook(() => useFavicon(null));
    expect(none.result.current).toBeNull();
    const unknown = renderHook(() => useFavicon("unknown.test"));
    await waitFor(() => expect(tauri.invoke).toHaveBeenCalled());
    expect(unknown.result.current).toBeNull();
  });

  it("forgets every icon when browsing data is cleared, and asks again", async () => {
    tauri.invoke.mockResolvedValue("data:image/png;base64,AAA");
    const { result, rerender } = renderHook(({ host }) => useFavicon(host), {
      initialProps: { host: "cleared.test" },
    });
    await waitFor(() => expect(result.current).toBe("data:image/png;base64,AAA"));
    act(() => tauri.handler?.({ payload: { cleared: true } }));
    expect(result.current).toBeNull();
    expect(useFavicons.getState().icons).toEqual({});
    // Shown again, the host is asked for again rather than trusted from before the clear.
    tauri.invoke.mockClear();
    rerender({ host: "other.test" });
    rerender({ host: "cleared.test" });
    await waitFor(() =>
      expect(tauri.invoke).toHaveBeenCalledWith("browser_favicon", { host: "cleared.test" }),
    );
  });
});
