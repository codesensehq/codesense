// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { fileGateBytes, overFileGate, probeFile } from "./file-gate";

const MB = 1024 * 1024;

afterEach(() => vi.unstubAllGlobals());

describe("the size gates", () => {
  it("is 25 MB, or 100 MB for a PDF", () => {
    expect(fileGateBytes("doc")).toBe(25 * MB);
    expect(fileGateBytes("sheet")).toBe(25 * MB);
    expect(fileGateBytes("pdf")).toBe(100 * MB);
  });

  it("lets a file at the gate through and stops one byte over it", () => {
    expect(overFileGate("doc", 25 * MB)).toBe(false);
    expect(overFileGate("doc", 25 * MB + 1)).toBe(true);
    expect(overFileGate("pdf", 25 * MB + 1)).toBe(false);
    expect(overFileGate("pdf", 100 * MB)).toBe(false);
    expect(overFileGate("pdf", 100 * MB + 1)).toBe(true);
  });
});

describe("probeFile", () => {
  const respond = (init: { status?: number; length?: number | null; body?: Uint8Array }) => {
    const cancel = vi.fn();
    const body = init.body ?? new Uint8Array(4);
    const fetch = vi.fn().mockResolvedValue({
      ok: (init.status ?? 200) < 400,
      status: init.status ?? 200,
      headers: new Headers(init.length == null ? {} : { "content-length": String(init.length) }),
      body: { cancel },
      arrayBuffer: vi.fn().mockResolvedValue(body.buffer),
    });
    vi.stubGlobal("fetch", fetch);
    return { fetch, cancel };
  };

  it("reports a file over its gate without reading it", async () => {
    const { cancel } = respond({ length: 25 * MB + 1 });
    expect(await probeFile("http://f/x.docx", "doc", { read: true })).toEqual({
      kind: "over",
      size: 25 * MB + 1,
    });
    expect(cancel).toHaveBeenCalled();
  });

  it("reads a file under its gate when asked to", async () => {
    respond({ length: 4, body: new Uint8Array([1, 2, 3, 4]) });
    const probe = await probeFile("http://f/x.docx", "doc", { read: true });
    expect(probe.kind).toBe("ready");
    expect(probe.kind === "ready" && probe.bytes && new Uint8Array(probe.bytes)).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
  });

  it("only measures a file when not asked to read it", async () => {
    const { cancel } = respond({ length: 30 * MB });
    expect(await probeFile("http://f/x.pdf", "pdf", { read: false })).toEqual({
      kind: "ready",
      size: 30 * MB,
    });
    expect(cancel).toHaveBeenCalled();
  });

  it("stops a file with no length once its bytes run over", async () => {
    respond({ length: null, body: new Uint8Array(25 * MB + 1) });
    expect((await probeFile("http://f/x.docx", "doc", { read: true })).kind).toBe("over");
  });

  it("says when the file is gone, and when the server fails", async () => {
    respond({ status: 404 });
    expect((await probeFile("http://f/x.docx", "doc", { read: true })).kind).toBe("missing");
    respond({ status: 500 });
    expect((await probeFile("http://f/x.docx", "doc", { read: true })).kind).toBe("failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Load failed")));
    expect((await probeFile("http://f/x.docx", "doc", { read: true })).kind).toBe("failed");
  });
});
