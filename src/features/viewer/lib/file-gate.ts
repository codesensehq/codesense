// SPDX-License-Identifier: MIT
/**
 * The size gates of the PDF, Word and Excel viewers: 25 MB, or 100 MB for a PDF. A file over its
 * gate is not read or drawn; its tile offers Open in default app instead. The size is the length
 * the viewer's server answers with, so a file is measured without reading it.
 */
const MB = 1024 * 1024;

export type GatedType = "pdf" | "doc" | "sheet";

export const fileGateBytes = (type: GatedType): number => (type === "pdf" ? 100 * MB : 25 * MB);

export const overFileGate = (type: GatedType, size: number): boolean => size > fileGateBytes(type);

export type FileProbe =
  | { kind: "ready"; size: number | null; bytes?: ArrayBuffer }
  | { kind: "over"; size: number }
  | { kind: "missing" }
  | { kind: "failed" };

/** Asks `url` for its file: how long it is, and with `read` its bytes, unless it is over the gate
 *  of `type` (then the body is dropped unread). */
export async function probeFile(
  url: string,
  type: GatedType,
  { read, signal }: { read: boolean; signal?: AbortSignal },
): Promise<FileProbe> {
  try {
    const response = await fetch(url, { signal });
    if (response.status === 404 || response.status === 410) return { kind: "missing" };
    if (!response.ok) return { kind: "failed" };
    const header = response.headers.get("content-length");
    const length = header === null || header === "" ? NaN : Number(header);
    if (Number.isFinite(length) && overFileGate(type, length)) {
      void response.body?.cancel();
      return { kind: "over", size: length };
    }
    if (!read) {
      void response.body?.cancel();
      return { kind: "ready", size: Number.isFinite(length) ? length : null };
    }
    const bytes = await response.arrayBuffer();
    if (overFileGate(type, bytes.byteLength)) return { kind: "over", size: bytes.byteLength };
    return { kind: "ready", size: bytes.byteLength, bytes };
  } catch {
    return { kind: "failed" };
  }
}

/** What the Excel grid draws of a sheet: its first rows and columns, with a note of how many there are. */
export const SHEET_GATE = { rows: 5_000, cols: 200 } as const;
