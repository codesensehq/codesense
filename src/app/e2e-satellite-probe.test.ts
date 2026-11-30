// SPDX-License-Identifier: MIT
import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { probeReached, probeStage } from "./e2e-probe-stage";
import {
  collectProbeResults,
  markFirstFrame,
  markFrameLoaded,
  markReady,
  probeSlice,
  probeViewerProps,
  renderProbe,
} from "./e2e-satellite-probe";

describe("the satellite probe route", () => {
  it("renders a file in panes/ as a pane bound to the sibling content", () => {
    expect(probeViewerProps("/ctx/default/panes/probe.html")).toEqual({
      filePath: "/ctx/default/panes/probe.html",
      teamContentPath: "/ctx/default/content",
      pane: {
        contentRoot: "/ctx/default/content",
        panesDir: "/ctx/default/panes",
        fileName: "probe.html",
      },
    });
  });

  it("renders any other file from its own directory as the team content root", () => {
    expect(probeViewerProps("/orgs/local/team/content/probe.html")).toEqual({
      filePath: "/orgs/local/team/content/probe.html",
      teamContentPath: "/orgs/local/team/content",
      pane: null,
    });
  });

  it("hands over a one-item slice with no layout", () => {
    const source = probeSlice("pane-x", "o:t", "/a/probe.html");
    expect(source.current()).toEqual({
      label: "pane-x",
      layoutRef: null,
      items: [{ kind: "tab", team: "o:t", id: "/a/probe.html" }],
    });
    expect(source.current()).toBe(source.current());
  });

  describe("results", () => {
    let stop = () => {};
    afterEach(() => {
      stop();
      document.body.innerHTML = "";
    });

    // happy-dom loads no iframe page, so each frame gets a window of its own here, and a
    // message carries its source as set rather than as the DOM's MessageEvent keeps it.
    const frameWindow = () => {
      const frame = document.createElement("iframe");
      const contentWindow = {} as Window;
      Object.defineProperty(frame, "contentWindow", { value: contentWindow });
      document.body.append(frame);
      return contentWindow;
    };
    const post = (source: unknown, data: unknown) =>
      window.dispatchEvent(Object.assign(new Event("message"), { data, source }));

    it("keeps each probe:result its frames post, and nothing else", () => {
      const frame = frameWindow();
      stop = collectProbeResults();
      post(frame, { type: "probe:result", key: "read", text: "hello" });
      post(frame, { type: "probe:result", key: "push", text: "a.md" });
      post(frame, { type: "probe:other", key: "x", text: "no" });
      post(window, { type: "probe:result", key: "forged", text: "no" });
      post(null, { type: "probe:result", key: "forged", text: "no" });
      expect(window.__CODESENSE_PROBE_RESULTS__).toEqual({ read: "hello", push: "a.md" });
    });

    it("stops listening once removed", () => {
      const frame = frameWindow();
      collectProbeResults()();
      post(frame, { type: "probe:result", key: "read", text: "late" });
      expect(window.__CODESENSE_PROBE_RESULTS__).toEqual({});
    });
  });

  describe("first paint", () => {
    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("records the epoch ms of the first animation frame after a frame appears, once", async () => {
      const results: Record<string, string> = {};
      const root = document.createElement("div");
      document.body.append(root);
      const stop = markFirstFrame(root, results);
      await Promise.resolve();
      expect(results.painted).toBeUndefined();
      const before = Date.now();
      root.append(document.createElement("iframe"));
      await vi.waitFor(() => expect(results.painted).toBeDefined());
      const painted = Number(results.painted);
      expect(painted).toBeGreaterThanOrEqual(before);
      root.append(document.createElement("iframe"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(Number(results.painted)).toBe(painted);
      stop();
    });

    it("marks a frame already there when it starts", async () => {
      const results: Record<string, string> = {};
      const root = document.createElement("div");
      root.append(document.createElement("iframe"));
      document.body.append(root);
      const stop = markFirstFrame(root, results);
      await vi.waitFor(() => expect(results.painted).toBeDefined());
      stop();
    });
  });

  describe("handshake signals", () => {
    afterEach(() => {
      document.body.innerHTML = "";
    });

    it("records frame once an iframe under the root has a src, and not for a src-less one", async () => {
      const results: Record<string, string> = {};
      const root = document.createElement("div");
      document.body.append(root);
      const stop = markFrameLoaded(root, results);
      const placeholder = document.createElement("iframe");
      root.append(placeholder);
      await Promise.resolve();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(results.frame).toBeUndefined();
      const before = Date.now();
      placeholder.setAttribute("src", "about:blank#one");
      await vi.waitFor(() => expect(results.frame).toBeDefined());
      const frame = Number(results.frame);
      expect(frame).toBeGreaterThanOrEqual(before);
      placeholder.setAttribute("src", "about:blank#two");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(Number(results.frame)).toBe(frame);
      stop();
    });

    it("records frame for an iframe that already has a src when it starts", () => {
      const results: Record<string, string> = {};
      const root = document.createElement("div");
      const frame = document.createElement("iframe");
      frame.setAttribute("src", "about:blank");
      root.append(frame);
      document.body.append(root);
      markFrameLoaded(root, results)();
      expect(results.frame).toMatch(/^\d{13}$/);
    });

    it("names the first stage still missing", () => {
      expect(probeStage({})).toBe("frame");
      expect(probeStage({ painted: "1" })).toBe("frame");
      expect(probeStage({ painted: "1", frame: "2" })).toBe("ready");
      expect(probeStage({ painted: "1", frame: "2", ready: "3" })).toBe("visibility");
      expect(probeStage({ frame: "2", ready: "3", visibility: "true,false" })).toBe("visibility");
      expect(probeStage({ frame: "2", ready: "3", visibility: "false,true" })).toBe("read");
      expect(probeStage({ frame: "2", ready: "3", visibility: "true", read: "x" })).toBe("done");
    });

    it("counts a stage as reached once the probe is past it, whatever visibility does after", () => {
      const heard = { frame: "2", ready: "3", visibility: "true,false" };
      expect(probeReached("visibility", heard)).toBe(true);
      expect(probeReached("read", heard)).toBe(false);
      expect(probeReached("visibility", { frame: "2", ready: "3", visibility: "false" })).toBe(
        false,
      );
      // A finished probe whose visibility ends false is not stalled.
      expect(probeReached("visibility", { ...heard, visibility: "false", read: "x" })).toBe(true);
      expect(probeReached("read", { ...heard, read: "x" })).toBe(true);
      expect(probeReached("frame", {})).toBe(false);
      expect(probeReached("ready", { frame: "2", ready: "3" })).toBe(true);
    });

    it("writes ready on the first call of its callback and keeps it on a later one", async () => {
      const results: Record<string, string> = {};
      const onDocLoaded = markReady(results);
      expect(results.ready).toBeUndefined();
      onDocLoaded();
      expect(results.ready).toMatch(/^\d{13}$/);
      const ready = results.ready;
      await new Promise((resolve) => setTimeout(resolve, 5));
      onDocLoaded();
      expect(results.ready).toBe(ready);
    });

    it("passes the ready callback to the viewer as onDocLoaded", () => {
      const onDocLoaded = vi.fn();
      const element = renderProbe(
        { item: { kind: "tab", team: "o:t", id: "/a/probe.html" } } as never,
        onDocLoaded,
      );
      expect(isValidElement(element)).toBe(true);
      expect((element as { props: { onDocLoaded?: unknown } }).props.onDocLoaded).toBe(onDocLoaded);
    });
  });
});
