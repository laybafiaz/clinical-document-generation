import { expect, it } from "vitest";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
import { hitPassage } from "@/lib/knowledge/passage";
import { synthetic } from "./synthetic";
it("preserves query scope and puts page and printed passage in native links", () => {
  const url = new URL(
    sourceDocumentHref(
      { docId: "synthetic a", page: 21, sectionId: "section-20", passage: "Samples were measured." },
      new URLSearchParams("q=samples&docs=a&page=9"),
    ),
    "http://localhost",
  );
  expect(url.pathname).toBe("/knowledge/sources/synthetic%20a");
  expect(url.searchParams.get("page")).toBe("21");
  expect(url.searchParams.get("docs")).toBe("a");
  expect(url.searchParams.get("passage")).toBe("Samples were measured.");
});
it("uses printed words without numbered headings or table pipes", () =>
  expect(hitPassage({ ...synthetic.searchReply().hits[0], text: "1.2 Summary\nGroup | Dose | 10 mg" })).toBe(
    "Group Dose 10 mg",
  ));
