// The checklist's wording and which actions it offers (components/skillIntakeText.ts).
import { describe, expect, it } from "vitest";
import { actionsFor, holdsSubmission, sourceText, statusText } from "@/components/skillIntakeText";

describe("the intake checklist wording", () => {
  it("names each status", () => {
    expect(["unsatisfied", "proposed", "satisfied", "declined", "not_applicable"].map((s) => statusText(s as never))).toEqual(["Needed", "Proposed", "Done", "Left out", "Does not apply"]);
  });

  it("says where a value came from", () => {
    expect(sourceText({ source: "user_turn", evidence_ref: "" })).toBe("from your message");
    expect(sourceText({ source: "file", evidence_ref: "files:Template.docx|Example.docx" })).toBe("from Template.docx, Example.docx");
    expect(sourceText({ source: "decision", evidence_ref: "" })).toBe("your decision");
    expect(sourceText({ source: "default", evidence_ref: "" })).toBe("standard rules");
    expect(sourceText({ source: null, evidence_ref: "" })).toBe("");
  });

  it("marks the items that hold submission", () => {
    expect(holdsSubmission({ required: "for_submit" })).toBe(true);
    expect(holdsSubmission({ required: "always" })).toBe(false);
  });

  it("offers only what the server allows", () => {
    expect(actionsFor({ id: "template", status: "unsatisfied" }).map((a) => a.decision)).toEqual(["no_template"]);
    expect(actionsFor({ id: "template", status: "satisfied" })).toEqual([]);
    expect(actionsFor({ id: "purpose", status: "unsatisfied" })).toEqual([]);
    expect(actionsFor({ id: "does_not_do", status: "unsatisfied" }).map((a) => a.decision)).toEqual(["not_applicable", "declined"]);
    expect(actionsFor({ id: "output_example", status: "proposed" }).map((a) => a.decision)).toEqual(["not_applicable", "declined"]);
  });

  it("offers Accept only for a single proposed value the server can apply", () => {
    const value = { value: "Template_XY1234.docx", reason: "named like a template" };
    expect(actionsFor({ id: "template", status: "proposed", proposal: value }).map((a) => a.decision)).toEqual(["no_template", "confirmed"]);
    expect(actionsFor({ id: "name", status: "proposed", proposal: value }).map((a) => a.decision)).toEqual(["confirmed"]);
    expect(actionsFor({ id: "name", status: "proposed", proposal: { value: "", reason: "x" } })).toEqual([]);
    // A proposed outline is its mapping to the Word template, which the server stores on Accept.
    expect(actionsFor({ id: "outline", status: "proposed", proposal: value }).map((a) => a.decision)).toEqual(["confirmed"]);
    expect(actionsFor({ id: "section_rules", status: "proposed", proposal: value })).toEqual([]);
    expect(actionsFor({ id: "name", status: "satisfied", proposal: value })).toEqual([]);
  });
});
