import { describe, expect, it } from "vitest";
import {
  canChangeState,
  commentPlace,
  fieldLabel,
  filterCounts,
  matchesFilter,
  pendingRevision,
  rerunSettings,
  revisionDocuments,
  sectionHeadings,
  sectionLabel,
} from "@/lib/skillFeedback";

const revision = (id: string, baseline: string, status: "pending" | "accepted" | "discarded" = "accepted", comment_ids: string[] = []) => ({
  id,
  baseline_iteration_id: baseline,
  status,
  comment_ids,
});

describe("the comment filters", () => {
  const items = [{ feedback: "new" as const }, { feedback: "selected" as const }, { feedback: "applied" as const }, { feedback: "dismissed" as const }];

  it("lists new and selected comments as still to review", () => {
    expect(items.filter((item) => matchesFilter(item, "open")).map((item) => item.feedback)).toEqual(["new", "selected"]);
    expect(filterCounts(items)).toEqual({ open: 2, applied: 1, dismissed: 1, all: 4 });
  });
});

describe("which comments the creator can still change", () => {
  it("locks an incorporated comment and one in the pending revision", () => {
    const pending = revision("fbr-1", "it1", "pending", ["c2"]) as Parameters<typeof canChangeState>[1];
    expect(canChangeState({ id: "c1", feedback: "selected" }, pending)).toBe(true);
    expect(canChangeState({ id: "c2", feedback: "selected" }, pending)).toBe(false);
    expect(canChangeState({ id: "c3", feedback: "applied" }, undefined)).toBe(false);
    expect(canChangeState({ id: "c4", feedback: "dismissed" }, undefined)).toBe(true);
  });

  it("finds the one revision waiting for a decision", () => {
    const revisions = [revision("fbr-1", "it1"), revision("fbr-2", "it2", "pending")] as Parameters<typeof pendingRevision>[0];
    expect(pendingRevision(revisions)?.id).toBe("fbr-2");
    expect(pendingRevision([])).toBeUndefined();
  });
});

describe("the test documents a revision is compared on", () => {
  const iterations = [{ id: "it1" }, { id: "it2" }, { id: "it3" }, { id: "it4" }];

  it("pairs the baseline with the latest document generated after the revision", () => {
    const only = revision("fbr-1", "it2");
    expect(revisionDocuments(only, [only], iterations)).toEqual({ before: "it2", after: "it4" });
  });

  it("has nothing after the baseline until the skill is re-run", () => {
    const only = revision("fbr-1", "it4");
    expect(revisionDocuments(only, [only], iterations)).toEqual({ before: "it4", after: undefined });
  });

  it("stops an earlier revision at the next revision's baseline", () => {
    const first = revision("fbr-1", "it1");
    const second = revision("fbr-2", "it3");
    expect(revisionDocuments(first, [first, second], iterations)).toEqual({ before: "it1", after: "it3" });
    expect(revisionDocuments(second, [first, second], iterations)).toEqual({ before: "it3", after: "it4" });
  });

  it("offers no comparison when the baseline document is gone or there was none", () => {
    expect(revisionDocuments(revision("fbr-1", "it9"), [], iterations)).toEqual({});
    expect(revisionDocuments(revision("fbr-1", ""), [], iterations)).toEqual({});
  });
});

describe("re-running on the baseline's settings", () => {
  it("repeats a model-path document's model, answers and test case", () => {
    expect(rerunSettings({ model: "gemini-3.8-flash", answers: { study: "ABC-1" }, test_inputs: " Adult dosing ", engine: "" })).toEqual({
      model: "gemini-3.8-flash",
      options: { answers: { study: "ABC-1" }, test_inputs: "Adult dosing" },
    });
  });

  it("repeats the answers to the skill's structuring questions, so the re-run is written from the same answers", () => {
    expect(rerunSettings({ model: "chat", answers: { study: "ABC-1" }, structuring_answers: { "Is this an amendment?": "No" }, test_inputs: "", engine: "agents" })).toEqual({
      model: undefined,
      options: { answers: { study: "ABC-1" }, structuring: { "Is this an amendment?": "No" } },
    });
    expect(rerunSettings({ model: "chat", answers: {}, structuring_answers: { "Is this an amendment?": "No" }, test_inputs: "", engine: "agents" }).options).toEqual({ structuring: { "Is this an amendment?": "No" } });
  });

  it("leaves out the model of a document the agents wrote, which is the chat model", () => {
    expect(rerunSettings({ model: "gemini-3.8-flash", answers: {}, test_inputs: "", engine: "agents" })).toEqual({ model: undefined, options: undefined });
  });

  it("uses the defaults with no baseline", () => {
    expect(rerunSettings(undefined)).toEqual({});
  });
});

describe("naming what a revision changed", () => {
  it("reads section ids from {#id} anchors, or the heading's slug without one", () => {
    const headings = sectionHeadings("# Skill\n\n## 1. Dose and units {#dose}\ntext\n## Safety Notes\nmore");
    expect(headings.get("dose")).toBe("1. Dose and units");
    expect(headings.get("safety-notes")).toBe("Safety Notes");
    expect(sectionLabel("dose", headings)).toBe("1. Dose and units");
    expect(sectionLabel("renal-note", headings)).toBe("renal note");
  });

  it("labels the skill-wide fields", () => {
    expect(fieldLabel("instructions")).toBe("Instructions");
    expect(fieldLabel("do_not_use")).toBe("Do not use");
    expect(fieldLabel("something_new")).toBe("something new");
  });
});

describe("where a comment is", () => {
  it("names the document, page and section, and a removed document", () => {
    expect(commentPlace({ document: 2, page: 3, section: "Dose" })).toBe("Document 2 · page 3 · Dose");
    expect(commentPlace({ document: 1, page: 0, section: "" })).toBe("Document 1");
    expect(commentPlace({ document: 0, page: 1, section: "" })).toBe("Removed document · page 1");
  });
});
