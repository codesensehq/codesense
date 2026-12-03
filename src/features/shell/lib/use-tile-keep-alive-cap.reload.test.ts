// SPDX-License-Identifier: MIT
/** The status line a reload after eviction posts: a dashboard or file says so, a terminal not. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const posted = vi.hoisted(() => [] as Array<{ key?: string; text: string }>);
vi.mock("@/shared/stores/status-line-store", () => ({
  postStatusLine: (post: { key?: string; text: string }) => posted.push(post),
}));

import { sayEvictedReload } from "./use-tile-keep-alive-cap";

beforeEach(() => {
  posted.length = 0;
});

describe("sayEvictedReload", () => {
  it("names a dashboard that reloaded", () => {
    sayEvictedReload("dashboard:team:acme/widgets:default/board");
    expect(posted).toHaveLength(1);
    expect(posted[0].text).toMatch(/^Reloaded board: it was unloaded while hidden/);
  });

  it("says nothing for a terminal, which reattaches", () => {
    sayEvictedReload("agent:acme/widgets:default/dev");
    sayEvictedReload("tab-123");
    expect(posted).toEqual([]);
  });
});
