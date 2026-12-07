// SPDX-License-Identifier: MIT
import { deflateSync } from "node:zlib";

/**
 * A PDF for the viewer's tests, built when a test runs: `pages` pages, each titled "Page N",
 * and a photo (a sky over a sun, drawn as raw pixels) on the first page.
 */
export function pdfWithPhoto(pages = 12): Buffer {
  const objects: Buffer[] = [];
  const add = (body: string | Buffer): number => {
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"));
    return objects.length;
  };
  const W = 64;
  const H = 48;
  const pixels = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += 1) {
      const sun = (x - 44) ** 2 + (y - 12) ** 2 < 49;
      const at = (y * W + x) * 3;
      pixels[at] = sun ? 250 : 40;
      pixels[at + 1] = sun ? 220 : 110 + y;
      pixels[at + 2] = sun ? 60 : 220;
    }
  const photoData = deflateSync(pixels);
  // 1 catalog, 2 pages, 3 font, 4 photo, then a page and its content per page.
  const catalog = add("");
  const tree = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const photo = add(
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${photoData.length} >>\nstream\n`,
        "latin1",
      ),
      photoData,
      Buffer.from("\nendstream", "latin1"),
    ]),
  );
  const kids: number[] = [];
  for (let n = 1; n <= pages; n += 1) {
    const draw =
      `BT /F1 28 Tf 72 700 Td (Page ${n}) Tj ET\n` +
      (n === 1 ? `q 256 0 0 192 72 440 cm /Im1 Do Q\n` : "");
    const content = add(`<< /Length ${draw.length} >>\nstream\n${draw}endstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R ` +
          `/Resources << /Font << /F1 ${font} 0 R >>${n === 1 ? ` /XObject << /Im1 ${photo} 0 R >>` : ""} >> >>`,
      ),
    );
  }
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${tree} 0 R >>`, "latin1");
  objects[tree - 1] = Buffer.from(
    `<< /Type /Pages /Count ${pages} /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`,
    "latin1",
  );
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = [];
  let at = parts[0]!.length;
  objects.forEach((body, i) => {
    const chunk = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      body,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    offsets.push(at);
    parts.push(chunk);
    at += chunk.length;
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}
