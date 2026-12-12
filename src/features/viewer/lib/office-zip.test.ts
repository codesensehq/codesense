// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { checkOfficeLimits, OFFICE_LIMITS, OfficeLimitError, zipEntries } from "./office-zip";

/** A zip whose directory alone describes `entries` (names and declared unpacked sizes). */
function directory(entries: { name: string; unpacked: number }[]): ArrayBuffer {
  const enc = new TextEncoder();
  const parts = entries.map(({ name, unpacked }) => {
    const n = enc.encode(name);
    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint32(24, unpacked, true);
    header.setUint16(28, n.length, true);
    return [new Uint8Array(header.buffer), n];
  });
  const size = parts.reduce((sum, [h, n]) => sum + h.length + n.length, 0);
  const out = new Uint8Array(size + 22);
  let at = 0;
  for (const [h, n] of parts) {
    out.set(h, at);
    out.set(n, at + h.length);
    at += h.length + n.length;
  }
  const end = new DataView(out.buffer, size);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, 0, true);
  return out.buffer;
}

describe("Office limits", () => {
  it("are the limits an agent's Office reads are held to too (Guard::DEFAULT)", () => {
    const rust = readFileSync(
      resolve(__dirname, "../../../../src-tauri/crates/codesense-office/src/package.rs"),
      "utf8",
    );
    const value = (field: string) => {
      const m = new RegExp(`${field}: ([0-9_ *]+),`).exec(rust);
      if (!m) throw new Error(`no ${field} in Guard::DEFAULT`);
      return m[1]
        .replace(/_/g, "")
        .split("*")
        .reduce((product, n) => product * Number(n.trim()), 1);
    };
    expect(value("max_entries")).toBe(OFFICE_LIMITS.entries);
    expect(value("max_unpacked")).toBe(OFFICE_LIMITS.total);
    expect(value("max_part")).toBe(OFFICE_LIMITS.part);
  });

  it("read the parts a zip's directory lists", () => {
    const bytes = directory([
      { name: "[Content_Types].xml", unpacked: 10 },
      { name: "word/Document.xml", unpacked: 20 },
    ]);
    expect(zipEntries(bytes, 10, (m) => new OfficeLimitError(m))).toEqual([
      { name: "[content_types].xml", unpacked: 10 },
      { name: "word/document.xml", unpacked: 20 },
    ]);
    expect(() => checkOfficeLimits(bytes)).not.toThrow();
  });

  it("turn away a file that swells once unpacked, by its directory alone", () => {
    const half = OFFICE_LIMITS.total / 2 + 1;
    const bomb = directory([
      { name: "word/a.xml", unpacked: half },
      { name: "word/b.xml", unpacked: half },
    ]);
    expect(() => checkOfficeLimits(bomb)).toThrow(OfficeLimitError);
    const big = directory([{ name: "word/document.xml", unpacked: OFFICE_LIMITS.part + 1 }]);
    expect(() => checkOfficeLimits(big)).toThrow("A part unpacks too large");
  });

  it("turn away too many parts, and say plainly when it isn't a zip", () => {
    const many = directory(
      Array.from({ length: OFFICE_LIMITS.entries + 1 }, (_, i) => ({ name: `p${i}`, unpacked: 1 })),
    );
    expect(() => checkOfficeLimits(many)).toThrow(OfficeLimitError);
    expect(() => checkOfficeLimits(new TextEncoder().encode("not a zip").buffer)).toThrow(
      "Not a zip file",
    );
  });
});
