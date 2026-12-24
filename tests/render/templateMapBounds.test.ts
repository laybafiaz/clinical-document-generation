import { strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { MAX_MAP_PART_BYTES, MAX_MAP_TAGS, mapTemplateParts } from "@/server/render/templateMap";
import { templateParts } from "./templateFixtures";

const WORD = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const parts = (body: string) => ({ ...templateParts([]), "word/document.xml": strToU8(`<?xml version="1.0"?><w:document ${WORD}><w:body>${body}</w:body></w:document>`) });

// What surrounds the repeated tags: the declaration, the document and body (open and close), the paragraph and its
// properties list (open and close) are nine.
const WRAPPER_TAGS = 9;
const heapMb = () => process.memoryUsage().heapUsed / 1e6;
// The tag list of a part at the cap is measured at about 100 MB (render/templateMap.ts); the budget leaves room for
// what the collector has not yet freed.
const BUDGET_MB = 200;

describe("a document part past what the template map reads", () => {
  it("is not read when it is over the byte cap, and quickly", () => {
    const body = `<w:p><w:r><w:t>${"x".repeat(MAX_MAP_PART_BYTES)}</w:t></w:r></w:p>`;
    const started = Date.now();
    expect(mapTemplateParts(parts(body))).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("is read at the tag cap within the memory budget", () => {
    const body = `<w:p><w:pPr>${"<w:b/>".repeat(MAX_MAP_TAGS - WRAPPER_TAGS)}</w:pPr></w:p>`;
    const input = parts(body);
    const before = heapMb();
    const map = mapTemplateParts(input);
    expect(heapMb() - before).toBeLessThan(BUDGET_MB);
    expect(map?.blocks).toHaveLength(1);
  });

  it("is not read one tag past the cap, and quickly", () => {
    const input = parts(`<w:p><w:pPr>${"<w:b/>".repeat(MAX_MAP_TAGS - WRAPPER_TAGS + 1)}</w:pPr></w:p>`);
    const started = Date.now();
    expect(mapTemplateParts(input)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
