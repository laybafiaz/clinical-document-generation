import { describe, expect, it } from "vitest";
import { declaredMatchesUpload, resolveDeclaredSources, sampleSources, uploadLabels, type CatalogSource } from "@/server/agents/request";

// A sample run's uploaded files named by a section's declared **Sources:** (#5): each upload's labels are derived
// from its file name and its kind. Synthetic file names only.

const upload = (name: string, kind = "reference"): CatalogSource => ({ doc_id: `upload:s1:${name}`, labels: uploadLabels(name, kind), upload: true });

describe("uploadLabels", () => {
  it("is the file name without its extension, as words, and the file's kind", () => {
    expect(uploadLabels("XR-101_Stability_Study.docx", "reference")).toEqual(["xr 101 stability study", "reference"]);
    expect(uploadLabels("Protocol Synopses.PDF", "test-input")).toEqual(["protocol synopse", "test input"]);
  });
});

describe("declaredMatchesUpload", () => {
  const stability = "xr 101 stability study reference";
  it("matches when every word of the declared value but the generic ones is a word of the file's labels", () => {
    expect(declaredMatchesUpload("Stability study source document", stability)).toBe(true);
    expect(declaredMatchesUpload("Stability studies", stability)).toBe(true);
    expect(declaredMatchesUpload("stability-study", stability)).toBe(true);
    expect(declaredMatchesUpload("Stability study reference", stability)).toBe(true);
  });

  it("does not match on part of a word, on one shared word of a longer value, or on generic words only", () => {
    expect(declaredMatchesUpload("Stab study", stability)).toBe(false);
    expect(declaredMatchesUpload("Clinical study protocol", stability)).toBe(false);
    expect(declaredMatchesUpload("Source documents", stability)).toBe(false);
  });

  it("tries the declared value's reviewed alias code too", () => {
    expect(declaredMatchesUpload("tox reports", "xy 1234 nonclinical study report reference")).toBe(true);
    expect(declaredMatchesUpload("tox reports", "xy 1234 stability study reference")).toBe(false);
  });
});

describe("resolveDeclaredSources over a sample run's uploads", () => {
  const files = [upload("XR-101_Stability_Study.docx"), upload("XR-101_Protocol.pdf"), upload("notes.md")];

  it("narrows a section to the uploads its declared sources name, with no note", () => {
    expect(resolveDeclaredSources(["Stability study source document"], files)).toEqual({ sources: ["upload:s1:XR-101_Stability_Study.docx"], note: "" });
    expect(resolveDeclaredSources(["Protocol", "Stability study"], files)).toEqual({
      sources: ["upload:s1:XR-101_Stability_Study.docx", "upload:s1:XR-101_Protocol.pdf"],
      note: "",
    });
  });

  it("names the declared values that matched nothing when others did", () => {
    expect(resolveDeclaredSources(["Protocol", "Investigator brochure"], files)).toEqual({
      sources: ["upload:s1:XR-101_Protocol.pdf"],
      note: "No source chosen for this document matches the section's declared sources: Investigator brochure.",
    });
  });

  it("falls back to all the uploads with the note when nothing matches", () => {
    const resolved = resolveDeclaredSources(["Investigator brochure"], files);
    expect(resolved.sources).toEqual(files.map((file) => file.doc_id));
    expect(resolved.note).toBe('Declared sources "Investigator brochure" matched none of this document\'s sources, so it draws on all of them.');
  });

  it("leaves the note out when the run has exactly one uploaded file", () => {
    const one = [upload("notes.md")];
    expect(resolveDeclaredSources(["Investigator brochure"], one, undefined, 1)).toEqual({ sources: ["upload:s1:notes.md"], note: "" });
    expect(resolveDeclaredSources(["Notes", "Investigator brochure"], one, undefined, 1)).toEqual({ sources: ["upload:s1:notes.md"], note: "" });
    // A lone scanned PDF gives no text source, and is still the run's one upload.
    expect(resolveDeclaredSources(["Investigator brochure"], [], undefined, 1)).toEqual({ sources: [], note: "" });
  });

  it("keeps the note when one text source sits beside other uploads, such as an image or a video", () => {
    const resolved = resolveDeclaredSources(["Investigator brochure"], [upload("notes.md")], undefined, 2);
    expect(resolved.note).toContain("matched none");
    expect(resolveDeclaredSources(["Investigator brochure"], [upload("notes.md")]).note).toContain("matched none");
  });

  it("keeps the note for a single catalog source, which is not an upload", () => {
    const resolved = resolveDeclaredSources(["Investigator brochure"], [{ doc_id: "XY-1234-cmc", labels: ["cmc"] }]);
    expect(resolved.note).toContain("matched none");
  });
});

describe("sampleSources", () => {
  const inline = [
    { id: "upload:s1:XR-101_Stability_Study.docx", title: "XR-101_Stability_Study.docx", text: "x" },
    { id: "upload:s1:notes.md", title: "notes.md", text: "y" },
  ];
  it("gives each inline source its derived labels, by id, as an upload", () => {
    const sources = sampleSources({ sourceDocIds: [], sample: { inlineSources: inline, sources: [upload("XR-101_Stability_Study.docx")] } });
    expect(sources).toEqual([
      { doc_id: "upload:s1:XR-101_Stability_Study.docx", labels: ["xr 101 stability study", "reference"], upload: true },
      { doc_id: "upload:s1:notes.md", labels: [], upload: true },
    ]);
  });

  it("refuses library sources on a sample run", () => {
    expect(() => sampleSources({ sourceDocIds: ["XY-1234-cmc"], sample: { inlineSources: inline } })).toThrow(/only the skill's own files/);
  });
});
