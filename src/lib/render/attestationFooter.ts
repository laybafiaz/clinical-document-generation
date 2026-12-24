import { AlignmentType, Footer, ImageRun, PageNumber, Paragraph, TextRun } from "docx";

// The attestation slot of an export: a fixed sentence and an optional system
// footer image, both supplied as configuration (see attestation.ts). Nothing in
// this file reads the environment or the disk, so the browser bundle can use it.
// The text is fixed configuration, never model output.

export type AttestationImageType = "png" | "jpg";

export interface AttestationImage {
  data: Uint8Array;
  type: AttestationImageType;
  widthPx: number;
  heightPx: number;
}

export interface Attestation {
  text: string;
  image?: AttestationImage;
}

const MUTED = "5C6B7A";
const MAX_WIDTH_PX = 200;
const MAX_HEIGHT_PX = 48;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

let crcTable: Uint32Array | undefined;
function crc32(data: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// A PNG is accepted only when it is whole: the full signature, an IHDR first,
// every chunk inside the buffer with a matching CRC, at least one IDAT, and a
// closing IEND. A truncated or corrupt file is refused rather than embedded.
function parsePng(data: Uint8Array): AttestationImage | null {
  if (data.length < 8 + 25 + 12 || PNG_SIGNATURE.some((byte, i) => data[i] !== byte)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const chunkType = (at: number) => String.fromCharCode(data[at], data[at + 1], data[at + 2], data[at + 3]);
  let widthPx = 0;
  let heightPx = 0;
  let sawIdat = false;
  let offset = 8;
  for (let first = true; ; first = false) {
    if (offset + 12 > data.length) return null;
    const length = view.getUint32(offset);
    const type = chunkType(offset + 4);
    const end = offset + 12 + length;
    if (end > data.length) return null;
    if (view.getUint32(end - 4) !== crc32(data, offset + 4, end - 4)) return null;
    if (first) {
      if (type !== "IHDR" || length !== 13) return null;
      widthPx = view.getUint32(offset + 8);
      heightPx = view.getUint32(offset + 12);
    } else if (type === "IDAT") {
      sawIdat = true;
    } else if (type === "IEND") {
      if (!sawIdat || length !== 0) return null;
      return widthPx > 0 && heightPx > 0 ? { data, type: "png", widthPx, heightPx } : null;
    }
    offset = end;
  }
}

// A JPEG needs SOI at the start, EOI at the end (trailing zero padding allowed)
// and a SOF segment, which is where the dimensions are read.
function parseJpeg(data: Uint8Array): AttestationImage | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let last = data.length;
  while (last > 2 && data[last - 1] === 0) last -= 1;
  if (last < 4 || data[last - 2] !== 0xff || data[last - 1] !== 0xd9) return null;
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = data[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      const heightPx = (data[i + 5] << 8) | data[i + 6];
      const widthPx = (data[i + 7] << 8) | data[i + 8];
      return widthPx > 0 && heightPx > 0 ? { data, type: "jpg", widthPx, heightPx } : null;
    }
    i += 2 + ((data[i + 2] << 8) | data[i + 3]);
  }
  return null;
}

// docx cannot embed SVG, so the footer asset must be a complete PNG (or JPG). The
// type is read from the file's own bytes, not its name, so a renamed SVG is refused.
export function parseAttestationImage(data: Uint8Array): AttestationImage | null {
  return parsePng(data) ?? parseJpeg(data);
}

// The image scaled to fit the footer, aspect ratio kept.
export function footerImageSize(image: AttestationImage): { width: number; height: number } {
  const scale = Math.min(1, MAX_WIDTH_PX / image.widthPx, MAX_HEIGHT_PX / image.heightPx);
  return { width: Math.round(image.widthPx * scale), height: Math.round(image.heightPx * scale) };
}

// The Word footer. Without an attestation it is exactly the page number alone.
export function buildFooter(attestation: Attestation | null): Footer {
  const pageNumber = new Paragraph({
    alignment: AlignmentType.RIGHT,
    children: [
      new TextRun({ text: "Page ", color: MUTED, size: 16 }),
      new TextRun({ children: [PageNumber.CURRENT], color: MUTED, size: 16 }),
    ],
  });
  if (!attestation) return new Footer({ children: [pageNumber] });
  const children: Paragraph[] = [
    new Paragraph({
      alignment: AlignmentType.LEFT,
      children: [new TextRun({ text: attestation.text, color: MUTED, size: 16 })],
    }),
  ];
  if (attestation.image) {
    const { width, height } = footerImageSize(attestation.image);
    children.push(
      new Paragraph({
        alignment: AlignmentType.LEFT,
        children: [
          new ImageRun({
            type: attestation.image.type,
            data: attestation.image.data,
            transformation: { width, height },
            altText: { name: "System footer", title: "System footer", description: "System footer" },
          }),
        ],
      }),
    );
  }
  children.push(pageNumber);
  return new Footer({ children });
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const base64 = (data: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(binary);
};

// The HTML footer content, placed in the print frame's tfoot so it repeats on
// every printed page the way the running header does. Empty when not configured.
export function footerHtml(attestation: Attestation | null): string {
  if (!attestation) return "";
  let image = "";
  if (attestation.image) {
    const { width, height } = footerImageSize(attestation.image);
    const mime = attestation.image.type === "jpg" ? "jpeg" : "png";
    image = `<img class="doc-attestation-image" alt="" src="data:image/${mime};base64,${base64(attestation.image.data)}" width="${width}" height="${height}">`;
  }
  return `<div class="doc-attestation"><p class="doc-attestation-text">${escapeHtml(attestation.text)}</p>${image}</div>`;
}

export const FOOTER_CSS = `
/* Attestation footer: tfoot repeats at the foot of every printed page. */
.doc-frame > tfoot > tr > td { padding: 8pt 0 0; border-top: 0.5pt solid #D5DBE1; }
.doc-attestation { font-family: "IBM Plex Sans", Arial, sans-serif; font-size: 8pt; color: #5C6B7A; }
.doc-attestation-text { margin: 0 0 4pt; }
.doc-attestation-image { display: block; }
`;
