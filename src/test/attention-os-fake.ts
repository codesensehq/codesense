// SPDX-License-Identifier: MIT
import { vi } from "vitest";

/**
 * The OS boundary the "needs you" alerts reach, faked once for every test that drives
 * the real attention controller: the Tauri notification plugin and the Tauri window.
 * This module imports nothing from the app, so a `vi.mock` factory can load it:
 *
 *   vi.mock("@tauri-apps/plugin-notification", async () =>
 *     (await import("@/test/attention-os-fake")).notificationPluginMock());
 *   vi.mock("@tauri-apps/api/window", async () =>
 *     (await import("@/test/attention-os-fake")).windowMock());
 *
 * Call {@link resetOsFake} in `beforeEach`.
 */
export const osFake = {
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
  setBadgeCount: vi.fn(),
  setFocus: vi.fn(),
  focusCb: null as null | ((e: { payload: boolean }) => void),
};

export function notificationPluginMock() {
  return {
    isPermissionGranted: osFake.isPermissionGranted,
    requestPermission: osFake.requestPermission,
    sendNotification: osFake.sendNotification,
  };
}

export function windowMock() {
  return {
    getCurrentWindow: () => ({
      isFocused: () => Promise.resolve(true),
      onFocusChanged: (cb: (e: { payload: boolean }) => void) => {
        osFake.focusCb = cb;
        return Promise.resolve(() => {});
      },
      setBadgeCount: (n?: number) => {
        osFake.setBadgeCount(n);
        return Promise.resolve();
      },
      unminimize: () => Promise.resolve(),
      show: () => Promise.resolve(),
      setFocus: () => {
        osFake.setFocus();
        return Promise.resolve();
      },
    }),
  };
}

/** Permission granted, nothing sent, no focus listener yet. */
export function resetOsFake(): void {
  osFake.isPermissionGranted.mockReset().mockResolvedValue(true);
  osFake.requestPermission.mockReset().mockResolvedValue("granted");
  osFake.sendNotification.mockReset();
  osFake.setBadgeCount.mockReset();
  osFake.setFocus.mockReset();
  osFake.focusCb = null;
}

/** The window gains or loses focus. */
export const setFocused = (f: boolean) => osFake.focusCb?.({ payload: f });

/** Every notification sent so far, as `{ title, body }`. */
export const sentNotifications = () =>
  osFake.sendNotification.mock.calls.map((c) => c[0] as { title: string; body: string });

/** The titles of every notification sent so far. */
export const titles = () => sentNotifications().map((n) => n.title);
