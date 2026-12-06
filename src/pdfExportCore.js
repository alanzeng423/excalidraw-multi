/**
 * Zero-dependency ISO-32000 PDF 1.4 binary writer for multi-page JPEG slides/boards
 * with Unicode (UTF-16BE) document metadata and interactive PDF Outlines (bookmarks).
 */

const asciiEncoder = new TextEncoder();

function encodeAscii(str) {
  return asciiEncoder.encode(str);
}

/**
 * Encodes any Unicode string (including CJK & emoji) as a PDF UTF-16BE hex string `<FEFF...>`.
 */
export function encodePdfUnicodeHex(str) {
  const s = String(str ?? "");
  let hex = "FEFF";
  for (let i = 0; i < s.length; i += 1) {
    hex += s.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

/**
 * Parses a hex color (`#fff`, `#ffffff`, `#121212ff`) into PDF normalized `[r, g, b]` in `0..1`.
 */
export function hexToPdfRgb(hex, fallback = [1, 1, 1]) {
  if (typeof hex !== "string") return fallback;
  const clean = hex.trim().replace(/^#/, "");
  let r;
  let g;
  let b;
  if (clean.length === 3 || clean.length === 4) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length === 6 || clean.length === 8) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  } else {
    return fallback;
  }
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return fallback;
  return [
    Math.round((r / 255) * 10000) / 10000,
    Math.round((g / 255) * 10000) / 10000,
    Math.round((b / 255) * 10000) / 10000,
  ];
}

function fmtNum(n) {
  const num = Number(n) || 0;
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 1000) / 1000);
}

function formatPdfDate(date = new Date()) {
  const pad = (v) => String(v).padStart(2, "0");
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate()
  )}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(
    date.getUTCSeconds()
  )}Z`;
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Builds a complete, standards-compliant PDF 1.4 document from an array of rendered JPEG pages.
 *
 * @param {Array<{
 *   jpegBytes: Uint8Array,
 *   pixelWidth: number,
 *   pixelHeight: number,
 *   pageWidthPt: number,
 *   pageHeightPt: number,
 *   drawX?: number,
 *   drawY?: number,
 *   drawW?: number,
 *   drawH?: number,
 *   bgColor?: string,
 *   bookmarkTitle?: string,
 * }>} pages
 * @param {{ title?: string, creator?: string, date?: Date }} [meta]
 * @returns {Uint8Array}
 */
export function buildPdfFromJpegPages(pages, meta = {}) {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error("At least one page is required to build a PDF.");
  }

  // Object allocation plan:
  // 1: Catalog
  // 2: Pages
  // 3: Info
  // Per page i (0..N-1):
  //   pageObjId    = 4 + i * 3
  //   contentObjId = 5 + i * 3
  //   imageObjId   = 6 + i * 3
  // Optional Outlines (if any page has bookmarkTitle):
  //   outlinesRootId = 4 + N * 3
  //   outlineItem[k] = outlinesRootId + 1 + k

  const pageCount = pages.length;
  const pageObjIds = [];
  const bookmarkEntries = [];

  for (let i = 0; i < pageCount; i += 1) {
    const pId = 4 + i * 3;
    pageObjIds.push(pId);
    const bm = String(pages[i].bookmarkTitle || "").trim();
    if (bm) {
      bookmarkEntries.push({ title: bm, pageObjId: pId });
    }
  }

  const hasOutlines = bookmarkEntries.length > 0;
  const outlinesRootId = 4 + pageCount * 3;
  const totalObjects = hasOutlines
    ? outlinesRootId + bookmarkEntries.length
    : 3 + pageCount * 3;

  const objects = new Array(totalObjects + 1);

  // 1. Catalog
  objects[1] = [
    encodeAscii(
      `<< /Type /Catalog /Pages 2 0 R${
        hasOutlines ? ` /Outlines ${outlinesRootId} 0 R /PageMode /UseOutlines` : ""
      } >>`
    ),
  ];

  // 2. Pages tree
  const kidsStr = pageObjIds.map((id) => `${id} 0 R`).join(" ");
  objects[2] = [
    encodeAscii(`<< /Type /Pages /Kids [${kidsStr}] /Count ${pageCount} >>`),
  ];

  // 3. Document Info
  const titleStr = encodePdfUnicodeHex(meta.title || "Excalidraw Board");
  const creatorStr = encodePdfUnicodeHex(meta.creator || "excalidraw-multi");
  const dateStr = formatPdfDate(meta.date instanceof Date ? meta.date : new Date());
  objects[3] = [
    encodeAscii(
      `<< /Title ${titleStr} /Creator ${creatorStr} /Producer ${creatorStr} /CreationDate (${dateStr}) >>`
    ),
  ];

  // Page, Content, Image objects
  for (let i = 0; i < pageCount; i += 1) {
    const p = pages[i];
    const jpeg =
      p.jpegBytes instanceof Uint8Array
        ? p.jpegBytes
        : new Uint8Array(p.jpegBytes);
    if (jpeg.byteLength === 0) {
      throw new Error(`Page ${i + 1} has empty JPEG image bytes.`);
    }

    const pageId = 4 + i * 3;
    const contentId = 5 + i * 3;
    const imageId = 6 + i * 3;

    const pw = Math.max(1, Number(p.pageWidthPt) || 841.89);
    const ph = Math.max(1, Number(p.pageHeightPt) || 595.28);
    const drawX = Number.isFinite(p.drawX) ? p.drawX : 0;
    const drawY = Number.isFinite(p.drawY) ? p.drawY : 0;
    const drawW = Math.max(1, Number.isFinite(p.drawW) ? p.drawW : pw);
    const drawH = Math.max(1, Number.isFinite(p.drawH) ? p.drawH : ph);
    const pdfBottomY = ph - drawY - drawH;

    const bgRgb = hexToPdfRgb(p.bgColor || "#ffffff", [1, 1, 1]);
    const contentStream = [
      `${fmtNum(bgRgb[0])} ${fmtNum(bgRgb[1])} ${fmtNum(bgRgb[2])} rg`,
      `0 0 ${fmtNum(pw)} ${fmtNum(ph)} re f`,
      "q",
      `${fmtNum(drawW)} 0 0 ${fmtNum(drawH)} ${fmtNum(drawX)} ${fmtNum(pdfBottomY)} cm`,
      "/Im0 Do",
      "Q",
      "",
    ].join("\n");
    const contentBytes = encodeAscii(contentStream);

    objects[pageId] = [
      encodeAscii(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmtNum(pw)} ${fmtNum(
          ph
        )}] /Resources << /ProcSet [/PDF /ImageC] /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`
      ),
    ];

    objects[contentId] = [
      encodeAscii(`<< /Length ${contentBytes.byteLength} >>\nstream\n`),
      contentBytes,
      encodeAscii("endstream"),
    ];

    const pxW = Math.max(1, Math.round(Number(p.pixelWidth) || 1));
    const pxH = Math.max(1, Math.round(Number(p.pixelHeight) || 1));
    objects[imageId] = [
      encodeAscii(
        `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.byteLength} >>\nstream\n`
      ),
      jpeg,
      encodeAscii("\nendstream"),
    ];
  }

  // Optional Outlines (bookmarks)
  if (hasOutlines) {
    const firstId = outlinesRootId + 1;
    const lastId = outlinesRootId + bookmarkEntries.length;
    objects[outlinesRootId] = [
      encodeAscii(
        `<< /Type /Outlines /First ${firstId} 0 R /Last ${lastId} 0 R /Count ${bookmarkEntries.length} >>`
      ),
    ];

    for (let k = 0; k < bookmarkEntries.length; k += 1) {
      const bm = bookmarkEntries[k];
      const objId = outlinesRootId + 1 + k;
      const prevPart = k > 0 ? ` /Prev ${objId - 1} 0 R` : "";
      const nextPart = k < bookmarkEntries.length - 1 ? ` /Next ${objId + 1} 0 R` : "";
      objects[objId] = [
        encodeAscii(
          `<< /Title ${encodePdfUnicodeHex(
            bm.title
          )} /Parent ${outlinesRootId} 0 R${prevPart}${nextPart} /Dest [${
            bm.pageObjId
          } 0 R /Fit] >>`
        ),
      ];
    }
  }

  // Assemble PDF binary with exact byte offsets for xref
  const chunks = [];
  let offset = 0;
  const pushBytes = (u8) => {
    chunks.push(u8);
    offset += u8.byteLength;
  };

  // Header + binary marker comment (high bytes > 127 per PDF spec)
  pushBytes(encodeAscii("%PDF-1.4\n"));
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const offsets = new Array(totalObjects + 1).fill(0);

  for (let id = 1; id <= totalObjects; id += 1) {
    offsets[id] = offset;
    pushBytes(encodeAscii(`${id} 0 obj\n`));
    for (const part of objects[id]) {
      pushBytes(part);
    }
    pushBytes(encodeAscii("\nendobj\n"));
  }

  const xrefOffset = offset;
  let xref = `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= totalObjects; id += 1) {
    xref += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pushBytes(encodeAscii(xref));

  const trailer = `trailer\n<< /Size ${
    totalObjects + 1
  } /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  pushBytes(encodeAscii(trailer));

  return concatBytes(chunks);
}
