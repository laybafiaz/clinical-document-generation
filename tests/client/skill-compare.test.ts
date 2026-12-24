// The pure side of the compare view (components/skillCompare.ts): aligning two documents' sections by id, the
// paragraph diff, citations and sources, why a section changed, the run context, a document against the output example,
// and which documents a viewer may compare.
import { describe, expect, it } from "vitest";
import {
  alignSections,
  alignWithExample,
  alignedIds,
  canPairTesters,
  changedAnswerKeys,
  changedInputFiles,
  citationChange,
  comparable,
  compareRole,
  runOrder,
  runReasons,
  contextDifferences,
  creatorRuns,
  paragraphDiff,
  runContext,
  sectionReasons,
  sectionsComparable,
  skillWideReasons,
  sourcesUsed,
  testerRuns,
} from "@/components/skillCompare";
import { readSampleUnits, type SampleUnit } from "@/lib/sampleRun";
import type { SkillIteration } from "@/lib/skillOptimize";

// Synthetic: an invented skill for study QZ-4471.
const unit = (over: Partial<SampleUnit> & { sectionId: string }): SampleUnit => ({
  heading: over.sectionId,
  kind: "evidence",
  status: "FILLED_CITED",
  contentMd: "",
  citations: [],
  note: "",
  agent: "",
  sources: [],
  sourceNote: "",
  hash: "h1",
  generatedIn: "",
  ...over,
});

const run = (id: string, units: SampleUnit[] | undefined, over: Record<string, unknown> = {}): SkillIteration =>
  ({ id, output: "", rules: "Be brief.", guardrails: "", criteria: "", model: "m1", generated_by: "", test_inputs: "", input_files: ["csr.md"], created_at: "2026-10-10", units, ...over }) as unknown as SkillIteration;

const cite = (file: string, locator: string) => ({ sourceId: `upload:s1:${file}`, locator });

describe("paragraphDiff", () => {
  it("keeps what is shared, and reads a changed paragraph as one removed and one added", () => {
    const parts = paragraphDiff("One.\n\nTwo.\n\nThree.", "One.\n\nTwo changed.\n\nThree.\n\nFour.");
    expect(parts).toEqual([
      { kind: "same", text: "One." },
      { kind: "removed", text: "Two." },
      { kind: "added", text: "Two changed." },
      { kind: "same", text: "Three." },
      { kind: "added", text: "Four." },
    ]);
  });

  it("is empty for two empty texts and all added for an empty before", () => {
    expect(paragraphDiff("", "")).toEqual([]);
    expect(paragraphDiff("", "A.\n\nB.")).toEqual([{ kind: "added", text: "A." }, { kind: "added", text: "B." }]);
  });
});

describe("alignedIds", () => {
  it("follows the right side, placing a left-only section after the one before it on the left", () => {
    const left = [unit({ sectionId: "a" }), unit({ sectionId: "gone" }), unit({ sectionId: "b" })];
    const right = [unit({ sectionId: "b" }), unit({ sectionId: "a" }), unit({ sectionId: "new" })];
    expect(alignedIds(left, right)).toEqual(["b", "a", "gone", "new"]);
    expect(alignedIds([unit({ sectionId: "first" }), unit({ sectionId: "a" })], [unit({ sectionId: "a" })])).toEqual(["first", "a"]);
  });
});

describe("alignSections", () => {
  it("matches sections by id, not by their place in the document", () => {
    const left = run("l", [
      unit({ sectionId: "summary", contentMd: "Forty adults.", citations: [cite("csr.md", "§2")] }),
      unit({ sectionId: "safety", contentMd: "No deaths." }),
    ]);
    const right = run("r", [
      unit({ sectionId: "safety", contentMd: "No deaths." }),
      unit({ sectionId: "summary", contentMd: "Forty adults.", citations: [cite("csr.md", "§2")] }),
    ]);
    const rows = alignSections(left, right);
    expect(rows.map((row) => [row.sectionId, row.state])).toEqual([["safety", "unchanged"], ["summary", "unchanged"]]);
    expect(rows.every((row) => row.reasons.length === 0)).toBe(true);
  });

  it("reports status change, diff, citations and sources for a changed section, and the sections on one side only", () => {
    const left = run("l", [
      unit({ sectionId: "summary", status: "NEEDS_AUTHOR", contentMd: "", sources: ["upload:s1:csr.md"] }),
      unit({ sectionId: "old", contentMd: "Old." }),
    ]);
    const right = run("r", [
      unit({ sectionId: "summary", hash: "h2", contentMd: "Forty adults.", citations: [cite("csr.md", "§2"), cite("pro.md", "p1")] }),
      unit({ sectionId: "fresh", contentMd: "New." }),
    ]);
    const [summary, old, fresh] = alignSections(left, right);
    expect(summary).toMatchObject({ sectionId: "summary", state: "changed", statusChange: { from: "NEEDS_AUTHOR", to: "FILLED_CITED" } });
    expect(summary.diff).toEqual([{ kind: "added", text: "Forty adults." }]);
    expect(summary.citations).toEqual({ added: ["csr.md, §2", "pro.md, p1"], removed: [] });
    expect(summary.sourcesLeft).toEqual(["csr.md"]);
    expect(summary.sourcesRight).toEqual(["csr.md", "pro.md"]);
    expect(summary.reasons).toEqual(["The section was edited."]);
    expect(old).toMatchObject({ sectionId: "old", state: "removed" });
    expect(old.reasons).toEqual(["Only in the left document."]);
    expect(fresh).toMatchObject({ sectionId: "fresh", state: "added" });
    expect(fresh.reasons).toEqual(["Only in the right document."]);
  });

  it("says why: an edit, a regeneration, a skill-wide change and changed input documents; an answer change is not put on a section", () => {
    const left = run("l", [unit({ sectionId: "s", contentMd: "A." })], { answers: { phase: "2" }, structuring_answers: { "Who reads it?": "Team" }, rules: "Be brief.", model: "m1" });
    const right = run("r", [unit({ sectionId: "s", hash: "h2", contentMd: "B." })], {
      answers: { phase: "3" }, structuring_answers: { "Who reads it?": "Team" }, rules: "Be thorough.", model: "m2", input_files: ["csr.md", "pro.md"], regenerated_sections: ["s"],
    });
    const [row] = alignSections(left, right);
    expect(row.reasons).toEqual([
      "The section was edited.",
      "The section was regenerated.",
      "The skill's rules or guardrails changed.",
      "The skill's model changed.",
      "The input documents changed.",
    ]);
  });

  it("shows a section whose definition changed although its text, status and citations did not", () => {
    const [row] = alignSections(run("l", [unit({ sectionId: "s", contentMd: "Same.", hash: "a" })]), run("r", [unit({ sectionId: "s", contentMd: "Same.", hash: "b" })]));
    expect(row.state).toBe("changed");
    expect(row.reasons).toEqual(["The section's definition changed; the text is the same."]);
    const [edited] = alignSections(run("l", [unit({ sectionId: "s", contentMd: "A.", hash: "a" })]), run("r", [unit({ sectionId: "s", contentMd: "B.", hash: "b" })]));
    expect(edited.reasons).toEqual(["The section was edited."]);
  });

  it("does not invent a cause: a section that changed with nothing recorded says so", () => {
    const [row] = alignSections(run("l", [unit({ sectionId: "s", contentMd: "A." })]), run("r", [unit({ sectionId: "s", contentMd: "B." })]));
    expect(row.reasons).toEqual(["No change to the skill is recorded for this section."]);
  });
});

describe("reasons, answers and input files", () => {
  it("sectionReasons names a section only one side has", () => {
    expect(sectionReasons(undefined, unit({ sectionId: "x" }), { skillWide: [], regenerated: [] })).toEqual(["Only in the right document."]);
    expect(sectionReasons(unit({ sectionId: "x" }), undefined, { skillWide: [], regenerated: [] })).toEqual(["Only in the left document."]);
  });

  it("says added or removed only when the runs' order is known, whichever side is newer", () => {
    const only = (side: "left" | "right", order: "right-newer" | "left-newer") =>
      side === "right" ? sectionReasons(undefined, unit({ sectionId: "x" }), { skillWide: [], regenerated: [], order }) : sectionReasons(unit({ sectionId: "x" }), undefined, { skillWide: [], regenerated: [], order });
    expect(only("right", "right-newer")).toEqual(["Added to the skill since the left document."]);
    expect(only("left", "right-newer")).toEqual(["Removed from the skill since the left document."]);
    expect(only("left", "left-newer")).toEqual(["Added to the skill since the right document."]);
    expect(only("right", "left-newer")).toEqual(["Removed from the skill since the right document."]);
  });

  it("alignSections reads the order from created_at, the owner's run on the left being the newer one", () => {
    const withUnits = (id: string, createdAt: string, ids: string[]) => run(id, ids.map((sectionId) => unit({ sectionId })), { created_at: createdAt });
    const [added] = alignSections(withUnits("l", "2026-10-09", ["a"]), withUnits("r", "2026-10-11", ["a", "b"])).filter((row) => row.sectionId === "b");
    expect(added.reasons).toEqual(["Added to the skill since the left document."]);
    const [other] = alignSections(withUnits("l", "2026-10-11", ["a", "b"]), withUnits("r", "2026-10-09", ["a"])).filter((row) => row.sectionId === "b");
    expect(other.reasons).toEqual(["Added to the skill since the right document."]);
    expect(runOrder({ created_at: "2026-10-09" }, { created_at: "2026-10-11" })).toBe("right-newer");
    expect(runOrder({ created_at: "2026-10-11" }, { created_at: "2026-10-09" })).toBe("left-newer");
    expect(runOrder({ created_at: "" }, { created_at: "2026-10-09" })).toBe("unknown");
    expect(runOrder({ created_at: "2026-10-09" }, { created_at: "2026-10-09" })).toBe("unknown");
  });

  it("reports a changed answer once for the run, never on a section", () => {
    const left = run("l", [unit({ sectionId: "s", contentMd: "A." })], { answers: { phase: "2" } });
    const right = run("r", [unit({ sectionId: "s", contentMd: "B." })], { answers: { phase: "3" } });
    expect(runReasons(left, right)).toEqual(["An answer changed: phase."]);
    expect(alignSections(left, right)[0].reasons).toEqual(["No change to the skill is recorded for this section."]);
    expect(runReasons(left, left)).toEqual([]);
  });

  it("changedAnswerKeys ignores whitespace and lists keys from either side", () => {
    expect(changedAnswerKeys({ a: "1 ", b: "x" }, { a: "1", c: "y" })).toEqual(["b", "c"]);
  });

  it("changedInputFiles uses the stored revisions when both documents have them, the names otherwise", () => {
    const withRecord = (id: string, files: { id: string; file_id: string; size: number }[]) => run(id, [], { input_record: files });
    const a = withRecord("a", [{ id: "upload:s1:csr.md", file_id: "f1", size: 1 }, { id: "upload:s1:pro.md", file_id: "f2", size: 1 }]);
    const b = withRecord("b", [{ id: "upload:s1:csr.md", file_id: "f9", size: 1 }, { id: "upload:s1:pro.md", file_id: "f2", size: 1 }]);
    expect(changedInputFiles(a, b)).toEqual(["csr.md"]);
    expect(changedInputFiles(run("a", [], { input_files: ["x.md"] }), run("b", [], { input_files: ["x.md", "y.md"] }))).toEqual(["y.md"]);
    expect(skillWideReasons(a, b)).toEqual(["The input documents changed."]);
  });

  it("citationChange and sourcesUsed read the files, falling back to the allowed sources when nothing was cited", () => {
    expect(citationChange(unit({ sectionId: "s", citations: [cite("a.md", "p1")] }), unit({ sectionId: "s", citations: [cite("b.md", "p2")] }))).toEqual({ added: ["b.md, p2"], removed: ["a.md, p1"] });
    expect(sourcesUsed(unit({ sectionId: "s", sources: ["upload:s1:a.md"] }))).toEqual(["a.md"]);
    expect(sourcesUsed(unit({ sectionId: "s", sources: ["upload:s1:a.md"], citations: [cite("b.md", "p2")] }))).toEqual(["b.md"]);
    expect(sourcesUsed(undefined)).toEqual([]);
  });
});

describe("run context", () => {
  it("collects the skill version, prompt version, answers, input files, selection and model, and marks what differs", () => {
    const a = run("a", [], { generated_for: "v1.2", prompt_version: "test-writer/2+gov/2", answers: { phase: "3" }, structuring_answers: { q: "x" }, input_selection: ["csr.md"] });
    const b = run("b", [unit({ sectionId: "s" })], { generated_for: "v1.3", engine: "agents", answers: { phase: "3" }, model: "m2", test_inputs: "A 10 mg tablet." });
    const left = runContext(a);
    const right = runContext(b);
    expect(left).toMatchObject({ skillVersion: "v1.2", promptVersion: "test-writer/2+gov/2", model: "m1", answers: { phase: "3" }, structuringAnswers: { q: "x" }, selection: ["csr.md"], author: "the creator" });
    expect(right).toMatchObject({ skillVersion: "v1.3", promptVersion: "Document agents", testCase: "A 10 mg tablet." });
    expect([...contextDifferences(left, right)].sort()).toEqual(["model", "promptVersion", "selection", "skillVersion", "structuringAnswers", "testCase"]);
  });

  it("names a tester's run by the tester", () => {
    expect(runContext(run("a", [], { generated_by: "Sarah Chen", generated_by_email: "sarah.chen@example.invalid" })).author).toBe("Sarah Chen");
  });
});

describe("sectionsComparable", () => {
  it("needs units on both sides; a model-written document keeps the text compare", () => {
    const withUnits = run("a", [unit({ sectionId: "s" })]);
    expect(sectionsComparable(withUnits, run("b", [unit({ sectionId: "s" })]))).toBe(true);
    expect(sectionsComparable(withUnits, run("c", undefined))).toBe(false);
    expect(sectionsComparable(undefined, withUnits)).toBe(false);
    expect(readSampleUnits(withUnits.units)).toHaveLength(1);
  });
});

describe("alignWithExample", () => {
  const units = [
    unit({ sectionId: "study-summary", heading: "1. Study summary", contentMd: "Forty adults.\n\nBy design." }),
    unit({ sectionId: "extra", heading: "Extra notes", contentMd: "Added." }),
    unit({ sectionId: "safety", heading: "Safety", contentMd: "No deaths." }),
  ];
  const example = [
    { heading: "Study Summary", text: "Forty adults.\n\nOpen label." },
    { heading: "Safety", text: "No deaths." },
    { heading: "Conclusions", text: "It worked." },
  ];

  it("matches headings on the template map's key, and lists what only one side has", () => {
    const rows = alignWithExample(units, example);
    expect(rows.map((row) => [row.heading, row.match])).toEqual([
      ["Study Summary", "matched"],
      ["Extra notes", "extra"],
      ["Safety", "matched"],
      ["Conclusions", "missing"],
    ]);
    expect(rows[0].diff).toEqual([
      { kind: "same", text: "Forty adults." },
      { kind: "removed", text: "Open label." },
      { kind: "added", text: "By design." },
    ]);
    expect(rows[2].diff.every((part) => part.kind === "same")).toBe(true);
  });

  it("keeps a run of adjacent extra sections in the document's order", () => {
    const rows = alignWithExample(
      [unit({ sectionId: "intro", heading: "Introduction" }), unit({ sectionId: "x1", heading: "Extra one" }), unit({ sectionId: "x2", heading: "Extra two" }), unit({ sectionId: "x3", heading: "Extra three" }), unit({ sectionId: "end", heading: "Conclusions" })],
      [{ heading: "Introduction", text: "" }, { heading: "Conclusions", text: "" }],
    );
    expect(rows.map((row) => row.heading)).toEqual(["Introduction", "Extra one", "Extra two", "Extra three", "Conclusions"]);
    const lead = alignWithExample([unit({ sectionId: "a", heading: "Alpha" }), unit({ sectionId: "b", heading: "Beta" }), unit({ sectionId: "intro", heading: "Introduction" })], [{ heading: "Introduction", text: "" }]);
    expect(lead.map((row) => row.heading)).toEqual(["Alpha", "Beta", "Introduction"]);
  });

  it("matches a unit by its section id too, and pairs a repeated heading in order", () => {
    const rows = alignWithExample([unit({ sectionId: "study-summary", heading: "Overview" }), unit({ sectionId: "notes", heading: "Notes" }), unit({ sectionId: "n2", heading: "Notes" })], [
      { heading: "Study summary", text: "" }, { heading: "Notes", text: "" }, { heading: "Notes", text: "" },
    ]);
    expect(rows.map((row) => row.match)).toEqual(["matched", "matched", "matched"]);
    expect(rows[1].unit?.sectionId).toBe("notes");
    expect(rows[2].unit?.sectionId).toBe("n2");
  });
});

describe("who may compare what", () => {
  const maya = { email: "maya.patel@example.invalid", name: "Maya Patel" };
  const owner = maya.email;
  const mine = run("m1", []);
  const sarah = run("t1", [], { generated_by_email: "Sarah.Chen@example.invalid", generated_by: "Sarah Chen" });
  const sam = run("t2", [], { generated_by_email: "sam.nguyen@example.invalid", generated_by: "Sam Nguyen" });
  const older = run("t3", [], { generated_by: "Sarah Chen" });
  const all = [mine, sarah, sam, older];

  it("decides the role from the skill's owner and the viewer's address, not from which runs exist", () => {
    expect(compareRole(owner, maya)).toBe("owner");
    expect(compareRole("MAYA.patel@example.invalid", maya)).toBe("owner");
    expect(compareRole(owner, { email: "sarah.chen@example.invalid", name: "Sarah Chen" })).toBe("tester");
    // An owner with only tester runs on the list is still the owner; a stranger with only creator runs is not.
    expect(compareRole(owner, maya)).toBe("owner");
    expect(compareRole(undefined, maya)).toBe("tester");
  });

  it("the owner compares every document and may pair a tester's run, an older name-only one included, with their own", () => {
    expect(comparable(all, "owner", maya).map((item) => item.id)).toEqual(["m1", "t1", "t2", "t3"]);
    expect(canPairTesters(all, "owner")).toBe(true);
    expect(creatorRuns(all).map((item) => item.id)).toEqual(["m1"]);
    expect(testerRuns(all).map((item) => item.id)).toEqual(["t1", "t2", "t3"]);
    expect(canPairTesters([mine], "owner")).toBe(false);
    expect(canPairTesters([sarah, sam], "owner")).toBe(false);
  });

  it("a tester compares only their own documents, by address or, on an older run, by name; no pairing", () => {
    const sarahViewer = { email: "sarah.chen@example.invalid", name: "Sarah Chen" };
    const visible = comparable(all, "tester", sarahViewer);
    expect(visible.map((item) => item.id)).toEqual(["t1", "t3"]);
    expect(canPairTesters(visible, "tester")).toBe(false);
    expect(canPairTesters(all, "tester")).toBe(false);
    // Another tester's name-only run is not theirs, and a name never stands in for a different address.
    expect(comparable(all, "tester", { email: "sam.nguyen@example.invalid", name: "Sam Nguyen" }).map((item) => item.id)).toEqual(["t2"]);
    expect(comparable(all, "tester", { email: "sarah.chen@example.invalid", name: "" }).map((item) => item.id)).toEqual(["t1"]);
  });

  it("a viewer with no address has no role and sees no runs, the creator's included", () => {
    expect(compareRole(owner, undefined)).toBe("nobody");
    expect(compareRole(owner, { name: "Maya Patel" })).toBe("nobody");
    expect(comparable(all, "nobody", { name: "Maya Patel" })).toEqual([]);
    expect(comparable(all, "tester", undefined)).toEqual([]);
  });

  it("never labels a tester's name-only run as the creator's", () => {
    expect(runContext(older).author).toBe("Sarah Chen");
    expect(runContext(mine).author).toBe("the creator");
  });
});
