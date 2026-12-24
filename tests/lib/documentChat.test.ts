import { describe, expect, it } from "vitest";
import { applyArgs, chatIntent, chooseSection, evidenceQuery, flagReason, rewriteNotes, toExpandEvidence } from "@/lib/client/documentChat";
import type { Evidence, SkillSection, Unit } from "@/lib/types";

const section = (id: string, heading: string): SkillSection => ({ id, heading, expectation: "", sources: [], contentHash: "" });
const sections = [section("background", "Background"), section("dose", "Dose Table"), section("dose-notes", "Dose Table Notes")];

describe("chatIntent", () => {
  it("reads accept, flag, regenerate and evidence requests, and treats anything else as a rewrite", () => {
    expect(chatIntent("Accept")).toBe("accept");
    expect(chatIntent("please approve section 2")).toBe("accept");
    expect(chatIntent("flag this, the units look wrong")).toBe("flag");
    expect(chatIntent("Regenerate Background", sections)).toBe("regenerate");
    expect(chatIntent("can you redo section 1")).toBe("regenerate");
    expect(chatIntent("generate section 2 again")).toBe("regenerate");
    expect(chatIntent("find evidence for pediatric dosing")).toBe("evidence");
    expect(chatIntent("show me sources for section 2")).toBe("evidence");
    expect(chatIntent("make section 3 shorter and cite the CSR")).toBe("rewrite");
  });

  it("never reads approval, or a command, out of the middle of a sentence", () => {
    expect(chatIntent("the approver accepts this wording")).toBe("rewrite");
    expect(chatIntent("make it read like an accepted protocol")).toBe("rewrite");
    expect(chatIntent("I can't accept this, rewrite it")).toBe("rewrite");
    expect(chatIntent("don't flag anything, just shorten it")).toBe("rewrite");
    expect(chatIntent("why did you regenerate this?")).toBe("rewrite");
  });

  it("treats regenerate with instructions after it as a rewrite", () => {
    expect(chatIntent("redo section 2 with more detail")).toBe("rewrite");
    expect(chatIntent("regenerate Background but shorter", sections)).toBe("rewrite");
    expect(chatIntent("regenerate the Dose Table section please", sections)).toBe("regenerate");
  });
});

describe("flagReason", () => {
  it("keeps what the author said after the section", () => {
    expect(flagReason("flag section 2: dates are wrong", sections)).toBe("dates are wrong");
    expect(flagReason("flag this, the units look wrong")).toBe("the units look wrong");
    expect(flagReason("flag the Dose Table because totals do not add up", sections)).toBe("totals do not add up");
    expect(flagReason("flag")).toBe("");
    expect(flagReason("please flag it", sections)).toBe("");
  });
});

describe("chooseSection", () => {
  it("uses the section a message names when nothing is selected", () => {
    expect(chooseSection("make section 2 shorter", sections, null)).toMatchObject({ kind: "section", section: { id: "dose" } });
    expect(chooseSection("shorten the dose table notes", sections, null)).toMatchObject({ kind: "section", section: { id: "dose-notes" } });
    expect(chooseSection("shorten the Dose Table", sections, null)).toMatchObject({ kind: "section", section: { id: "dose" } });
    expect(chooseSection("section 9", sections, null)).toEqual({ kind: "none" });
    expect(chooseSection("make it shorter", sections, null)).toEqual({ kind: "none" });
    expect(chooseSection("make it shorter", [sections[0]], null)).toMatchObject({ kind: "section", section: { id: "background" } });
  });

  it("prefers the selected section, and asks before working on a different one the message names", () => {
    expect(chooseSection("make it shorter", sections, "background")).toMatchObject({ kind: "section", section: { id: "background" } });
    expect(chooseSection("tighten section 1", sections, "background")).toMatchObject({ kind: "section", section: { id: "background" } });
    expect(chooseSection("tighten §1", sections, "dose")).toMatchObject({ kind: "confirm", named: { id: "background" }, selected: { id: "dose" } });
  });

  it("does not read a section of another document, or part of a word, as a section name", () => {
    expect(chooseSection("use section 5 of the protocol", sections, null)).toEqual({ kind: "none" });
    expect(chooseSection("cite section 3 in the CSR", sections, "dose")).toMatchObject({ kind: "section", section: { id: "dose" } });
    expect(chooseSection("add the backgrounder text", sections, null)).toEqual({ kind: "none" });
    expect(chooseSection("add the background text", sections, null)).toMatchObject({ kind: "section", section: { id: "background" } });
  });
});

describe("evidenceQuery", () => {
  it("takes the words after for/about/on, and leaves the query to the server otherwise", () => {
    expect(evidenceQuery("find evidence for pediatric dosing.")).toBe("pediatric dosing");
    expect(evidenceQuery("search sources about renal impairment")).toBe("renal impairment");
    expect(evidenceQuery("find evidence")).toBe("");
  });

  it("leaves a request that only names a section to the server", () => {
    expect(evidenceQuery("find evidence for section 2", sections)).toBe("");
    expect(evidenceQuery("find sources for §3.", sections)).toBe("");
    expect(evidenceQuery("find evidence for the Dose Table section", sections)).toBe("");
    expect(evidenceQuery("find evidence for section 2 pediatric dosing", sections)).toBe("pediatric dosing");
  });
});

describe("rewriteNotes", () => {
  it("sends the request alone for an empty section, and asks for a rewrite of an existing one", () => {
    expect(rewriteNotes(" Summarise the pediatric data ", false)).toBe("Author's request: Summarise the pediatric data");
    expect(rewriteNotes("make it shorter", true)).toBe("Rewrite the current draft of this section as the author asks.\n\nAuthor's request: make it shorter");
  });

  it("keeps the draft and the evidence out of the instruction", () => {
    expect(rewriteNotes("make it shorter", true)).not.toContain("Current draft");
    expect(rewriteNotes("make it shorter", true)).not.toContain("Evidence");
  });
});

describe("toExpandEvidence", () => {
  it("sends each chosen excerpt with its source and locator", () => {
    const evidence: Evidence = { assetId: "csr", title: "CSR", kind: "evidence", page: 4, locator: "CSR p.4", excerpt: "12 patients were under 6.", score: 0.9, retriever: "rag" };
    expect(toExpandEvidence([evidence])).toEqual([{ sourceId: "csr", locator: "CSR p.4", text: "12 patients were under 6." }]);
  });
});

describe("applyArgs", () => {
  const unit = (contentMd: string) => ({ contentMd, version: 4 }) as Unit;
  const draft = { text: "New text.", notes: "Author's request: shorter", baseVersion: 3 };

  it("fills an empty section and overrides a written one, always with the notes and the draft's version", () => {
    expect(applyArgs(draft, unit("  "))).toEqual({ type: "FILL_PLACEHOLDER", after: "New text.", assistNotes: draft.notes, expectedVersion: 3 });
    expect(applyArgs(draft, unit("Old text."))).toEqual({ type: "OVERRIDE_WRONG", after: "New text.", assistNotes: draft.notes, expectedVersion: 3 });
  });
});
