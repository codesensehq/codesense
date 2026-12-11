// SPDX-License-Identifier: MIT
/**
 * The limits an Office file (Word, Excel) is held to before any of it is unpacked, and the zip
 * directory they are read from. An Office file is a zip whose directory says how large each part
 * is once unpacked, so a file built to swell (a few KB that unpack to gigabytes) is turned away by
 * its own directory. The same limits as `Guard::DEFAULT` in `codesense-office`, so a viewer and an
 * agent accept the same files.
 */
const MB = 1024 * 1024;

export const OFFICE_LIMITS = {
  /** Parts in the zip. */
  entries: 5_000,
  /** All parts, unpacked. */
  total: 256 * MB,
  /** One part, unpacked. */
  part: 128 * MB,
} as const;

/** An Office file over one of the limits: the tile says it is too large to show. */
export class OfficeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfficeLimitError";
  }
}

export interface ZipEntry {
  /** The part's name, lower-cased. */
  name: string;
  /** Its size once unpacked, as the directory says. */
  unpacked: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

/** The entries the zip in `bytes` lists, read from its directory alone: `overLimit` names why a
 *  file with more than `maxEntries` parts is refused before they are read. Throws a plain Error
 *  when it isn't a readable zip. */
export function zipEntries(
  bytes: ArrayBuffer,
  maxEntries: number,
  overLimit: (message: string) => Error,
): ZipEntry[] {
  const view = new DataView(bytes);
  let end = -1;
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 22 - 0xffff); i -= 1) {
    if (view.getUint32(i, true) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("Not a zip file");
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  let offset = view.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff)
    throw new Error("A zip64 file is not supported");
  if (count > maxEntries) throw overLimit(`The file has ${count} parts`);
  if (offset + size > end) throw new Error("The zip directory is out of range");
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== CENTRAL)
      throw new Error("The zip directory is damaged");
    const unpacked = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    if (offset + 46 + nameLength > bytes.byteLength)
      throw new Error("The zip directory is damaged");
    const name = decoder.decode(new Uint8Array(bytes, offset + 46, nameLength)).toLowerCase();
    entries.push({ name, unpacked });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Throws `OfficeLimitError` when the Office file in `bytes` declares more than `OFFICE_LIMITS`
 *  allow, and a plain Error when it isn't a readable zip. */
export function checkOfficeLimits(bytes: ArrayBuffer): void {
  const limit = (message: string) => new OfficeLimitError(message);
  let total = 0;
  for (const entry of zipEntries(bytes, OFFICE_LIMITS.entries, limit)) {
    total += entry.unpacked;
    if (entry.unpacked > OFFICE_LIMITS.part) throw limit("A part unpacks too large");
    if (total > OFFICE_LIMITS.total) throw limit("The file unpacks too large");
  }
}
