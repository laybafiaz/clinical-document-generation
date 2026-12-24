import { describe, expect, it } from "vitest";
import { libraryNotice, loadedSources, sourceDetail, sourcesLegend, toggleSource } from "@/lib/librarySources";
import type { SourceDocument } from "@/shared/knowledge/v2/model";

const doc = { doc_id: "pf-1", title: "Stability report", status: "loaded", document_type: "Report", collection: "CMC" } as SourceDocument;

describe("toggleSource", () => {
  it("adds a document at the end, in the order chosen", () => {
    expect(toggleSource([], "pf-1")).toEqual(["pf-1"]);
    expect(toggleSource(["pf-1"], "pf-2")).toEqual(["pf-1", "pf-2"]);
  });

  it("takes a chosen document out and keeps the rest in order", () => {
    expect(toggleSource(["pf-1", "pf-2", "pf-3"], "pf-2")).toEqual(["pf-1", "pf-3"]);
  });

  it("does not change the list it is given", () => {
    const chosen = ["pf-1"];
    toggleSource(chosen, "pf-2");
    toggleSource(chosen, "pf-1");
    expect(chosen).toEqual(["pf-1"]);
  });
});

describe("sourcesLegend", () => {
  it("counts the chosen documents once there are any", () => {
    expect(sourcesLegend([])).toBe("Library sources");
    expect(sourcesLegend(["pf-1", "pf-2"])).toBe("Library sources (2 chosen)");
  });
});

describe("libraryNotice", () => {
  it("says the Library is loading until it answers", () => {
    expect(libraryNotice(null, null)).toBe("Loading Library documents…");
  });

  it("shows no notice when there are documents to choose", () => {
    expect(libraryNotice([doc], null)).toBeNull();
  });

  it("names a failed read, and otherwise says nothing is published", () => {
    expect(libraryNotice([], "Library unavailable")).toBe("Library documents could not be loaded: Library unavailable");
    expect(libraryNotice([], null)).toBe("No Library documents are published yet.");
  });
});

describe("loadedSources", () => {
  it("leaves out parked documents, which have no readable sections, and keeps the order", () => {
    const parked: SourceDocument = { ...doc, doc_id: "pf-2", status: "parked" };
    const other = { ...doc, doc_id: "pf-3" };
    expect(loadedSources([doc, parked, other]).map((item) => item.doc_id)).toEqual(["pf-1", "pf-3"]);
  });
});

describe("sourceDetail", () => {
  it("joins the type and collection, leaving out what is missing", () => {
    expect(sourceDetail(doc)).toBe("Report · CMC");
    expect(sourceDetail({ document_type: "", collection: "CMC" } as SourceDocument)).toBe("CMC");
    expect(sourceDetail({ document_type: "", collection: "" } as SourceDocument)).toBe("");
  });
});
