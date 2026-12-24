import { describe, expect, it } from "vitest";
import { NO_DOCUMENT_NAMED, documentOpening } from "@/components/documentOpening";

// The document page before its document is open: never a form to start another document.

describe("opening a document", () => {
  it("is loading while the named document has not answered", () => {
    expect(documentOpening("doc-1", null)).toEqual({ state: "loading" });
  });

  it("has failed, with the reason, once the document could not be read", () => {
    expect(documentOpening("doc-1", "Unknown document: doc-1")).toEqual({
      state: "failed",
      message: "Unknown document: doc-1",
    });
  });

  it("has failed when the link names no document", () => {
    expect(documentOpening(undefined, null)).toEqual({ state: "failed", message: NO_DOCUMENT_NAMED });
    expect(documentOpening("", null)).toEqual({ state: "failed", message: NO_DOCUMENT_NAMED });
  });
});
