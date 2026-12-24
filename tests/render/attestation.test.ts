import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { loadAttestation } from "@/lib/render/attestation";
import { parseAttestationImage, type Attestation } from "@/lib/render/attestationFooter";
import { renderDocumentDocx } from "@/lib/render/documentDocx";
import { renderDocumentHtml } from "@/lib/render/documentHtml";
import { browserAttestation } from "@/lib/render/testDocument";
import type { DocumentMeta, Skill, Unit } from "@/lib/types";

// A real 1x1 PNG, and a 2x3 JPEG header (SOI, SOF0, EOI) that is enough to read dimensions.
const PNG = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x03, 0x00, 0x02, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
const SVG = new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'));

const doc = { id: "doc-1", skillId: "s", skillRev: "1", sourceIds: [], modelId: "gemini-3.1-flash-lite", createdAt: "2026-10-08T00:00:00Z" } as DocumentMeta;
const skill = { id: "s", version: "1", title: "Skill", sections: [], raw: "" } as unknown as Skill;
const units: Unit[] = [];

async function footerXml(attestation: Attestation | null) {
  const buffer = await renderDocumentDocx({ doc, skill, units, attestation });
  const zip = await JSZip.loadAsync(buffer);
  const name = Object.keys(zip.files).find((n) => /^word\/footer\d*\.xml$/.test(n));
  expect(name).toBeDefined();
  return { xml: await zip.file(name!)!.async("string"), zip };
}

const paragraphs = (xml: string) => (xml.match(/<w:p[ >]/g) ?? []).length;
const hasMedia = (zip: JSZip) => Object.keys(zip.files).some((n) => n.startsWith("word/media/"));

describe("attestation image types", () => {
  it("accepts PNG and JPG by content and reads their size", () => {
    expect(parseAttestationImage(PNG)).toMatchObject({ type: "png", widthPx: 1, heightPx: 1 });
    expect(parseAttestationImage(JPG)).toMatchObject({ type: "jpg", widthPx: 2, heightPx: 3 });
  });
  it("refuses a truncated PNG that has a valid prefix", () => {
    expect(parseAttestationImage(PNG.slice(0, 33))).toBeNull();
    expect(parseAttestationImage(PNG.slice(0, PNG.length - 12))).toBeNull();
    expect(parseAttestationImage(PNG.slice(0, PNG.length - 1))).toBeNull();
  });
  it("refuses a PNG whose IHDR CRC is wrong", () => {
    const bad = PNG.slice();
    bad[29] ^= 0xff;
    expect(parseAttestationImage(bad)).toBeNull();
  });
  it("refuses a PNG with only the first four signature bytes right", () => {
    const bad = PNG.slice();
    bad[4] = 0;
    expect(parseAttestationImage(bad)).toBeNull();
  });
  it("refuses a JPEG without EOI or without SOF", () => {
    expect(parseAttestationImage(JPG.slice(0, JPG.length - 2))).toBeNull();
    expect(parseAttestationImage(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  });
  it("refuses SVG and anything else; Word cannot embed SVG, so the asset must be a PNG", () => {
    expect(parseAttestationImage(SVG)).toBeNull();
    expect(parseAttestationImage(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("loadAttestation", () => {
  const root = mkdtempSync(path.join(tmpdir(), "attest-"));
  mkdirSync(path.join(root, "public", "branding"), { recursive: true });
  it("is null without text, even when the image exists", () => {
    writeFileSync(path.join(root, "public", "branding", "footer.png"), PNG);
    expect(loadAttestation({}, root)).toBeNull();
    expect(loadAttestation({ DOCGEN_WEB_ATTESTATION_TEXT: "   " }, root)).toBeNull();
  });
  it("reads the text and the image", () => {
    const loaded = loadAttestation({ DOCGEN_WEB_ATTESTATION_TEXT: " Attested. " }, root);
    expect(loaded?.text).toBe("Attested.");
    expect(loaded?.image?.type).toBe("png");
  });
  it("keeps the text and skips an image that is not PNG or JPG", () => {
    writeFileSync(path.join(root, "public", "branding", "footer.png"), SVG);
    expect(loadAttestation({ DOCGEN_WEB_ATTESTATION_TEXT: "Attested." }, root)).toEqual({ text: "Attested." });
  });
  it("is text only when there is no image file", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "attest-"));
    expect(loadAttestation({ DOCGEN_WEB_ATTESTATION_TEXT: "Attested." }, empty)).toEqual({ text: "Attested." });
  });
});

describe("Word export footer", () => {
  it("not configured: the page number alone, as before", async () => {
    const { xml, zip } = await footerXml(null);
    expect(paragraphs(xml)).toBe(1);
    expect(xml).toContain("Page ");
    expect(xml).toContain("PAGE");
    expect(xml).not.toContain("<w:drawing");
    expect(hasMedia(zip)).toBe(false);
  });
  it("text only: the attestation, then the page number", async () => {
    const { xml, zip } = await footerXml({ text: "Fixed attestation." });
    expect(paragraphs(xml)).toBe(2);
    expect(xml.indexOf("Fixed attestation.")).toBeLessThan(xml.indexOf("Page "));
    expect(xml).not.toContain("<w:drawing");
    expect(hasMedia(zip)).toBe(false);
  });
  it("text plus image: the attestation, the image, then the page number", async () => {
    const image = parseAttestationImage(PNG)!;
    const { xml, zip } = await footerXml({ text: "Fixed attestation.", image });
    expect(paragraphs(xml)).toBe(3);
    expect(xml).toContain("<w:drawing");
    expect(xml.indexOf("Fixed attestation.")).toBeLessThan(xml.indexOf("<w:drawing"));
    expect(xml.indexOf("<w:drawing")).toBeLessThan(xml.indexOf("Page "));
    expect(hasMedia(zip)).toBe(true);
  });
});

describe("HTML export footer", () => {
  const base = { doc, skill, units };
  it("not configured: no footer in the output", () => {
    const html = renderDocumentHtml(base);
    expect(html).not.toContain("tfoot");
    expect(html).not.toContain("doc-attestation");
    expect(renderDocumentHtml({ ...base, attestation: null })).toBe(html);
  });
  it("text only: a repeating table footer with the escaped text", () => {
    const html = renderDocumentHtml({ ...base, attestation: { text: "A <b> & C" } });
    expect(html).toContain("<tfoot>");
    expect(html).toContain("A &lt;b&gt; &amp; C");
    expect(html).not.toContain("<img");
  });
  it("text plus image: the image is inlined", () => {
    const html = renderDocumentHtml({ ...base, attestation: { text: "Attested.", image: parseAttestationImage(JPG)! } });
    expect(html).toContain('src="data:image/jpeg;base64,');
  });
});

describe("test-document footer source", () => {
  it("is null without text", async () => {
    expect(await browserAttestation("", async () => PNG)).toBeNull();
    expect(await browserAttestation(undefined, async () => PNG)).toBeNull();
  });
  it("text only when the image is missing or not PNG/JPG", async () => {
    expect(await browserAttestation("Attested.", async () => null)).toEqual({ text: "Attested." });
    expect(await browserAttestation("Attested.", async () => SVG)).toEqual({ text: "Attested." });
    expect(await browserAttestation("Attested.", async () => Promise.reject(new Error("x")))).toEqual({ text: "Attested." });
  });
  it("text plus image", async () => {
    expect((await browserAttestation("Attested.", async () => PNG))?.image?.type).toBe("png");
  });
});

describe("test-document footer warnings", () => {
  const warned = async (fetchImage: () => Promise<Uint8Array | null>) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await browserAttestation("Attested.", fetchImage);
      return { result, calls: warn.mock.calls.map((c) => String(c[0])) };
    } finally {
      warn.mockRestore();
    }
  };
  it("warns when the fetch fails", async () => {
    const { result, calls } = await warned(async () => Promise.reject(new Error("x")));
    expect(result).toEqual({ text: "Attested." });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("fetch failed");
  });
  it("warns when the fetch returns no image", async () => {
    const { calls } = await warned(async () => null);
    expect(calls).toHaveLength(1);
  });
  it("warns when the bytes are not a valid image", async () => {
    const { result, calls } = await warned(async () => PNG.slice(0, 40));
    expect(result).toEqual({ text: "Attested." });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("not a complete PNG or JPG");
  });
  it("does not warn for a valid image", async () => {
    const { calls } = await warned(async () => PNG);
    expect(calls).toHaveLength(0);
  });
});
