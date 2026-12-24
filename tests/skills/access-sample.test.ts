import { describe, expect, it } from "vitest";
import { toDetail, type Viewer } from "@/server/skills/access";
import { readSampleUnits } from "@/lib/sampleRun";
import { SkillRecord } from "@/shared/api/skills";

// A test document the document agents wrote, as each role on the skill sees it (server/skills/access.ts toDetail).
// Synthetic: the invented product XY-1234, and file names that mark what must not reach a viewer.
const OWNER = "maya.patel@example.com";
const TESTER = "sarah.chen@example.com";

const agentsIteration = (id: string, generatedByEmail = "") => ({
  id,
  output: `# XY-1234 Brief ${id}`,
  input_files: ["creator-protocol.md", "tester-own.md"],
  test_inputs: `CASE-TEXT for ${id}`,
  created_at: "Today 09:00",
  engine: "agents",
  units: [
    {
      sectionId: "background",
      heading: "Background",
      kind: "evidence",
      status: "FILLED_CITED",
      contentMd: "SECTION-TEXT XY-1234 is a synthetic tablet.",
      citations: [
        { sourceId: "upload:s1:creator-protocol.md", locator: "creator-protocol.md §2" },
        { sourceId: "upload:s1:tester-own.md", locator: "tester-own.md §1" },
      ],
      note: "",
      agent: "evidence_writer",
      sources: ["upload:s1:creator-protocol.md", "upload:s1:tester-own.md"],
      sourceNote: "",
      hash: "h",
      generatedIn: id,
    },
  ],
  answers: { strength: "ANSWER-10mg" },
  structuring_answers: { "Is this an amendment?": `STRUCTURING-ANSWER for ${id}` },
  source_ids: ["upload:s1:creator-protocol.md", "upload:s1:tester-own.md"],
  input_record: [
    { id: "upload:s1:creator-protocol.md", file_id: "f1", size: 1 },
    { id: "upload:s1:tester-own.md", file_id: "f2", size: 1 },
  ],
  fallback: { code: "inputs_not_extractable", files: ["creator-scan.pdf", "tester-own.pdf"] },
  ...(generatedByEmail ? { generated_by_email: generatedByEmail, generated_by: "Sarah Chen" } : {}),
});

const skill = SkillRecord.parse({
  id: "s1",
  name: "XY-1234 Brief",
  owner: OWNER,
  status: "published",
  version: "1.0",
  files: [
    { id: "f1", name: "creator-protocol.md", kind: "reference", stage: "creation", uploaded_by: OWNER },
    { id: "f2", name: "tester-own.md", kind: "test-input", stage: "testing", uploaded_by: TESTER },
    { id: "f3", name: "tester-own.pdf", kind: "test-input", stage: "testing", uploaded_by: TESTER },
  ],
  testers: [{ email: TESTER, name: "Sarah Chen" }],
  iterations: [agentsIteration("owner-run"), agentsIteration("tester-run", TESTER)],
  publication_document: "owner-run",
});

const viewer = (email: string, persona: string): Viewer => ({ email, name: email, persona });
const iterationsFor = (who: Viewer) => toDetail(skill, [], "", who).iterations;

describe("an agents test document, by role on the skill", () => {
  it("owner: every field of every document, whole", () => {
    const iterations = iterationsFor(viewer(OWNER, "skills-creator"));
    expect(iterations.map((item) => item.id)).toEqual(["owner-run", "tester-run"]);
    expect(iterations[0]).toMatchObject({ units: skill.iterations[0].units, source_ids: skill.iterations[0].source_ids, fallback: skill.iterations[0].fallback });
    expect(iterations.map((item) => item.test_inputs)).toEqual(["CASE-TEXT for owner-run", "CASE-TEXT for tester-run"]);
  });

  it("tester (a business administrator assigned as tester included): only their own runs, the creator's files named only as a skill document", () => {
    for (const persona of ["document-creator", "business-admin"]) {
      const iterations = iterationsFor(viewer(TESTER, persona));
      expect(iterations.map((item) => item.id)).toEqual(["tester-run"]);
      expect(JSON.stringify(iterations)).not.toMatch(/# XY-1234 Brief owner-run|CASE-TEXT for owner-run/);
      const run = iterations[0];
      expect(run.test_inputs).toBe("CASE-TEXT for tester-run");
      expect(run.structuring_answers).toEqual({ "Is this an amendment?": "STRUCTURING-ANSWER for tester-run" });
      expect(JSON.stringify(iterations)).not.toContain("STRUCTURING-ANSWER for owner-run");
      const text = JSON.stringify(run);
      expect(text).not.toContain("creator-protocol");
      expect(text).not.toContain("creator-scan");
      expect(readSampleUnits(run.units)[0].contentMd).toContain("SECTION-TEXT");
      expect(readSampleUnits(run.units)[0].citations).toEqual([
        { sourceId: "upload:hidden", locator: "Skill document §2" },
        { sourceId: "upload:s1:tester-own.md", locator: "tester-own.md §1" },
      ]);
      expect(run.source_ids).toEqual(["upload:hidden", "upload:s1:tester-own.md"]);
      expect(run.fallback).toEqual({ code: "inputs_not_extractable", files: ["a skill document", "tester-own.pdf"] });
      expect(run.input_files).toEqual(["tester-own.md"]);
    }
  });

  it("reviewer: the attached document whole, every other document without its page view or its sections", () => {
    const iterations = iterationsFor(viewer("jordan.lee@example.com", "business-admin"));
    const attached = iterations.find((item) => item.id === "owner-run")!;
    const other = iterations.find((item) => item.id === "tester-run")!;
    expect(attached.units).toEqual(skill.iterations[0].units);
    expect(other.output).toBe("");
    expect(other).toMatchObject({ units: [], source_ids: [], input_record: [], answers: {}, structuring_answers: {}, fallback: { files: [] }, test_inputs: "" });
    expect(JSON.stringify(other)).not.toMatch(/SECTION-TEXT|CASE-TEXT|STRUCTURING-ANSWER/);
    expect(attached.test_inputs).toBe("CASE-TEXT for owner-run");
  });

  it("other: no section text, sources, answers or file names on any document", () => {
    const iterations = iterationsFor(viewer("sam.nguyen@example.com", "document-creator"));
    for (const run of iterations) {
      expect(run).toMatchObject({ units: [], source_ids: [], input_record: [], answers: {}, structuring_answers: {}, input_files: [], fallback: { code: "inputs_not_extractable", files: [] } });
      const text = JSON.stringify(run);
      for (const leak of ["SECTION-TEXT", "CASE-TEXT", "creator-protocol", "tester-own", "creator-scan", "ANSWER-10mg", "STRUCTURING-ANSWER"]) expect(text).not.toContain(leak);
    }
  });
});
