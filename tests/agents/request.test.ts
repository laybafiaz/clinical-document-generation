import { synthetic } from "../knowledge/v2/synthetic";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_APPS,
  CATALOG_LOOKUP_CONCURRENCY,
  MAX_DOCUMENT_SOURCES,
  MAX_SECTIONS_PER_RUN,
  SPECIFIC_DOCUMENT_TYPES,
  agentAppFor,
  agentPrincipalId,
  buildGenerationRequest,
  catalogLookup,
  checkedSources,
  documentTypeFor,
  documentTypeSlug,
  planRuns,
  requestedSections,
  declaredMatchesLabel,
  normaliseSourceTerm,
  resolveDeclaredSources,
  sourceLabels,
  type CatalogSource,
  type GenerationInput,
} from "@/server/agents/request";
import { ContractId, DOCUMENT_TYPE_PATTERN } from "@/server/agents/contract";
import type { Deps } from "@/server/deps";
import { HttpError } from "@/server/errors";
import type { User } from "@/server/users/store";
import { SkillRecord } from "@/shared/api/skills";

// A synthetic, published QCS skill for the invented product XY-1234. Its sections are stored as Skill Studio
// stores them: a name and a content that may carry the Expectation, Sources and Mandatory text labels.
const skill = (overrides: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "skill-xy-1234-qcs",
    name: "XY-1234 QCS",
    status: "published",
    version: "1.0",
    document_type: "QCS EZ",
    description: "Writes the XY-1234 quality control summary.",
    instructions: "Cite every claim.",
    sections: [
      {
        name: "Background",
        content:
          "**Expectation:** Summarise the XY-1234 program.\n**Sources:** XY-1234-protocol\n" +
          '**Mandatory text:** "XY-1234 is an investigational product."',
      },
      { name: "Dosing", content: "Describe the XY-1234 tablet strengths." },
    ],
    ...overrides,
  });

const section = (name: string, sources: string) => ({
  name,
  content: `**Expectation:** Write ${name}.\n**Sources:** ${sources}`,
});

const user = (persona: User["persona"] = "document-creator", email = "sarah.chen@example.com"): User => ({
  email,
  name: "Sarah Chen",
  persona,
  role: "Document Author",
  initials: "SC",
  status: "active",
  sub: "",
});

// The synthetic Library: each document's knowledge-layer document_type_labels.
const LIBRARY: Record<string, string[]> = {
  "XY-1234-protocol": ["Protocol"],
  "XY-1234-cmc": ["CMC", "qcs"],
  "XY-1234-ib": [" IB "],
};
const catalog = vi.fn(async (docId: string): Promise<CatalogSource | null> =>
  Object.hasOwn(LIBRARY, docId) ? { doc_id: docId, labels: LIBRARY[docId] } : null,
);
const SECRET = "synthetic-session-secret-0123456789abcdef";

const input = (overrides: Partial<GenerationInput> = {}): GenerationInput => ({
  skill: skill(),
  documentId: "doc-XY-1234-001",
  sourceDocIds: ["XY-1234-protocol", "XY-1234-cmc"],
  inputs: { strength: "5 mg" },
  principal: user(),
  correlationId: "corr-0001",
  catalog,
  principalSecret: SECRET,
  ...overrides,
});

// The request alone, for the tests that look only at what is sent.
const build = async (given: GenerationInput) => (await buildGenerationRequest(given)).request;

const refusal = async (promise: Promise<unknown>): Promise<HttpError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    return error as HttpError;
  }
  throw new Error("expected a refusal");
};

describe("buildGenerationRequest", () => {
  it("builds the contract's request from a published skill", async () => {
    const request = await build(input());
    expect(request).toMatchObject({
      contractVersion: "1",
      documentType: "qcs_ez",
      documentId: "doc-XY-1234-001",
      skillId: "skill-xy-1234-qcs",
      skillVersion: "1.0",
      principal: { userId: agentPrincipalId(SECRET, "sarah.chen@example.com"), persona: "document-creator" },
      sourceIds: ["XY-1234-protocol", "XY-1234-cmc"],
      inputs: { strength: "5 mg" },
      correlationId: "corr-0001",
    });
  });

  it("takes only the document sections, with their labels, and never the skill's instruction headings", async () => {
    const { sections } = await build(input());
    expect(sections.map((s) => s.id)).toEqual(["background", "dosing"]);
    expect(sections[0]).toMatchObject({
      heading: "1. Background",
      expectation: "Summarise the XY-1234 program.",
      kind: "evidence",
      sources: ["XY-1234-protocol"],
      mandatoryText: "XY-1234 is an investigational product.",
    });
    expect(sections[1]).toMatchObject({ heading: "2. Dosing", expectation: "Describe the XY-1234 tablet strengths." });
  });

  it("puts mandatory text only on a section that declares it", async () => {
    const { sections } = await build(input());
    expect(sections[1].mandatoryText ?? null).toBeNull();
    expect(sections.every((s) => s.kind === "evidence")).toBe(true);
  });

  it("skips a section with nothing in it", async () => {
    const markdown = [
      "## Purpose\n\nWrites XY-1234 documents.",
      "## 1. Background {#background}\n\n**Expectation:** Summarise XY-1234.",
      "## {#blank}\n",
      "## 3. Stability {#stability}\n\n**Expectation:** Report XY-1234 stability.",
    ].join("\n\n");
    const { sections } = await build(input({ skill: skill({ skill_markdown: markdown }) }));
    expect(sections.map((s) => s.id)).toEqual(["background", "stability"]);
  });

  it("refuses a draft skill and a published status with a draft version", async () => {
    const draft = await refusal(build(input({ skill: skill({ status: "draft", version: "02" }) })));
    expect(draft).toMatchObject({ status: 409, code: "skill_not_published" });
    const label = await refusal(build(input({ skill: skill({ version: "1" }) })));
    expect(label.code).toBe("skill_not_published");
  });

  it("refuses a person who may not generate documents", async () => {
    const error = await refusal(build(input({ principal: user("skills-creator") })));
    expect(error).toMatchObject({ status: 403, code: "forbidden" });
  });

  it("refuses a correlation id the contract would refuse", async () => {
    const error = await refusal(build(input({ correlationId: "corr\n0001" })));
    expect(error).toMatchObject({ status: 422, code: "invalid_generation_request" });
  });

  it("refuses a skill whose sections would repeat an id", async () => {
    const sections = [
      { name: "Background", content: "**Expectation:** One." },
      { name: "Background", content: "**Expectation:** Two." },
    ];
    const error = await refusal(build(input({ skill: skill({ sections }) })));
    expect(error.code).toBe("invalid_generation_request");
  });
});

describe("the skill's rules and the author's instructions", () => {
  const AUTHOR = "Write for the XY-1234 CMC reviewers.\nKeep each section under a page.";

  it("sends the skill's rules, trimmed, as skillInstructions", async () => {
    const request = await build(
      input({ skill: skill({ instructions: "  Cite every claim.\nNever infer a dose.  " }) }),
    );
    expect(request.skillInstructions).toBe("Cite every claim.\nNever infer a dose.");
  });

  it("sends the author's instructions, trimmed, as instructions, keeping their line breaks", async () => {
    const request = await build(input({ authorInstructions: `  ${AUTHOR}\n ` }));
    expect(request.instructions).toBe(AUTHOR);
  });

  it("leaves out both when they are empty or only whitespace", async () => {
    const request = await build(input({ skill: skill({ instructions: " \n " }), authorInstructions: "  \t " }));
    expect(request).not.toHaveProperty("skillInstructions");
    expect(request).not.toHaveProperty("instructions");
    expect(await build(input())).not.toHaveProperty("instructions");
  });

  it("refuses the author's instructions over 4,000 characters with a typed 422 naming the field, never the text", async () => {
    await expect(build(input({ authorInstructions: "y".repeat(4_000) }))).resolves.toHaveProperty("instructions");
    const error = await refusal(build(input({ authorInstructions: `XY-1234 ${"y".repeat(4_000)}` })));
    expect(error).toMatchObject({
      status: 422,
      code: "instructions_too_long",
      details: { field: "instructions", max: 4_000 },
    });
    expect(`${error.message} ${JSON.stringify(error.details)}`).not.toContain("XY-1234");
  });

  it("refuses the author's instructions with a control character or a line separator, naming the field, never the text", async () => {
    const separator = String.fromCharCode(0x2028);
    for (const bad of [
      "XY-1234\u0000",
      "XY-1234\u001b[2J",
      `XY-1234${separator}forged`,
      "XY-1234\u0085",
      "XY-1234\ra",
      "XY-1234\r\r\nb",
      "XY-1234\n\rb",
      "\rXY-1234",
      "XY-1234\r",
      " XY-1234",
      "XY-1234 ",
    ]) {
      const error = await refusal(build(input({ authorInstructions: bad })));
      expect(error).toMatchObject({ status: 422, code: "invalid_instructions", details: { field: "instructions" } });
      expect(`${error.message} ${JSON.stringify(error.details)}`).not.toContain("XY-1234");
    }
  });

  it("refuses null instructions, and keeps CRLF line breaks", async () => {
    const error = await refusal(build(input({ authorInstructions: null as unknown as string })));
    expect(error).toMatchObject({ status: 422, code: "invalid_instructions", details: { field: "instructions" } });
    const request = await build(input({ authorInstructions: "XY-1234 a\r\nb" }));
    expect(request.instructions).toBe("XY-1234 a\r\nb");
  });

  it("refuses the skill's rules over 8,000 characters with a typed 422 rather than cutting them", async () => {
    await expect(build(input({ skill: skill({ instructions: "z".repeat(8_000) }) }))).resolves.toHaveProperty(
      "skillInstructions",
    );
    const error = await refusal(build(input({ skill: skill({ instructions: `XY-1234 ${"z".repeat(8_000)}` }) })));
    expect(error).toMatchObject({
      status: 422,
      code: "skill_instructions_too_long",
      details: { field: "skillInstructions", max: 8_000 },
    });
    expect(`${error.message} ${JSON.stringify(error.details)}`).not.toContain("XY-1234");
  });

  it("keeps the skill's guardrails beside its rules, as their own field", async () => {
    const request = await build(
      input({ skill: skill({ guardrails: "Never invent protocol facts." }), authorInstructions: AUTHOR }),
    );
    expect(request).toMatchObject({
      guardrails: "Never invent protocol facts.",
      skillInstructions: "Cite every claim.",
      instructions: AUTHOR,
    });
  });
});

describe("a section's declared sources", () => {
  const sources = async (declared: string, sourceDocIds = ["XY-1234-protocol", "XY-1234-cmc", "XY-1234-ib"]) => {
    const request = await build(input({ skill: skill({ sections: [section("Summary", declared)] }), sourceDocIds }));
    return request.sections[0];
  };

  it("are document-type labels, matched case-insensitively and trimmed against each source's labels", async () => {
    expect((await sources("protocol, ib")).sources).toEqual(["XY-1234-protocol", "XY-1234-ib"]);
    expect((await sources("  CMC ")).sources).toEqual(["XY-1234-cmc"]);
  });

  it("follow the document's source order, not the order they are declared in", async () => {
    const first = await sources("ib, protocol", ["XY-1234-ib", "XY-1234-cmc", "XY-1234-protocol"]);
    expect(first.sources).toEqual(["XY-1234-ib", "XY-1234-protocol"]);
  });

  it("may name one of the document's doc_ids directly", async () => {
    const got = await sources("XY-1234-cmc, protocol");
    expect(got.sources).toEqual(["XY-1234-protocol", "XY-1234-cmc"]);
    expect(got.note).toBe("");
  });

  it("leave a note naming the labels that matched nothing, and keep the ones that matched", async () => {
    const got = await sources("protocol, nonclinical, stability");
    expect(got.sources).toEqual(["XY-1234-protocol"]);
    expect(got.note).toContain("nonclinical, stability");
    expect(got.note).not.toContain("protocol,");
  });

  it("give the section every source of the document, and a note saying so, when none of them matches", async () => {
    const got = await sources("Stability data");
    expect(got.sources).toEqual(["XY-1234-protocol", "XY-1234-cmc", "XY-1234-ib"]);
    expect(got.note).toBe(
      `Declared sources "Stability data" matched none of this document's sources, so it draws on all of them.`,
    );
  });

  it("give the section no source when none matches and the option says none, and say so", async () => {
    const { sections } = await build(
      input({ skill: skill({ sections: [section("Summary", "Stability data")] }), sectionsWithoutSources: "none" }),
    );
    expect(sections[0].sources).toEqual([]);
    expect(sections[0].note).toContain('"Stability data" matched none');
    expect(sections[0].note).toContain("so it has no source");
  });

  it("never match a doc_id the document did not choose", async () => {
    const got = await sources("XY-1234-ib, protocol", ["XY-1234-protocol"]);
    expect(got.sources).toEqual(["XY-1234-protocol"]);
    expect(got.note).toContain("XY-1234-ib");
  });

  it("keep the note within the contract's limit", () => {
    const many = Array.from({ length: 300 }, (_, index) => `missing-label-${index}`);
    const { note } = resolveDeclaredSources(many, [{ doc_id: "XY-1234-cmc", labels: ["CMC"] }]);
    expect(note.length).toBeLessThanOrEqual(2_000);
  });
});

describe("matching a declared source against the Library's document-type codes", () => {
  // The synthetic Library, labelled with the knowledge layer's codes (tools/docs-loader/catalog.json).
  const library: CatalogSource[] = [
    { doc_id: "XY-1234-tox-28d", labels: ["nonclinical_study_report"] },
    { doc_id: "XY-1234-protocol", labels: ["clinical_study_protocol"] },
    { doc_id: "XY-1234-mec-memo", labels: ["nonclinical_memo"] },
    { doc_id: "XY-1234-nco-draft", labels: ["nonclinical_overview"] },
  ];
  const resolve = (...declared: string[]) => resolveDeclaredSources(declared, library);
  const ALL = library.map((source) => source.doc_id);

  it("matches a phrase holding every word of a code: the NCO's toxicology study reports", () => {
    expect(resolve("Nonclinical toxicology study reports")).toEqual({ sources: ["XY-1234-tox-28d"], note: "" });
    expect(declaredMatchesLabel("Nonclinical toxicology study reports", "nonclinical_study_report")).toBe(true);
  });

  it("matches a descriptive phrase through the alias table: a protocol synopsis", () => {
    expect(resolve("Protocol synopsis.")).toEqual({ sources: ["XY-1234-protocol"], note: "" });
    expect(declaredMatchesLabel("tox reports", "nonclinical_study_report")).toBe(true);
    expect(declaredMatchesLabel("PK report", "nonclinical_study_report")).toBe(true);
    expect(declaredMatchesLabel("NCO", "nonclinical_overview")).toBe(true);
    expect(declaredMatchesLabel("Study protocol", "clinical_study_protocol")).toBe(true);
  });

  it("reads the non-clinical and nonclinical spellings as one", () => {
    expect(declaredMatchesLabel("Non-clinical study reports", "nonclinical_study_report")).toBe(true);
    expect(declaredMatchesLabel("Non clinical Study Report", "nonclinical_study_report")).toBe(true);
    expect(declaredMatchesLabel("Non-clinical Overview", "nonclinical_overview")).toBe(true);
  });

  it("matches the ICH phrasings of a nonclinical study report by what it studied", () => {
    for (const declared of [
      "Pivotal GLP repeat-dose toxicology study reports",
      "Primary and secondary pharmacodynamic study reports",
      "Bioanalytical (BA) study reports",
      "Safety pharmacology study reports",
      "Single-dose pharmacokinetic study report",
      "Genotoxicity study reports",
      "Carcinogenicity study reports",
      "Reproductive and developmental toxicity study reports",
      "Toxicokinetic study reports",
    ]) {
      expect(declaredMatchesLabel(declared, "nonclinical_study_report"), declared).toBe(true);
    }
    expect(resolve("Bioanalytical (BA) study reports")).toEqual({ sources: ["XY-1234-tox-28d"], note: "" });
  });

  it("leaves 'study reports' alone to its reviewed alias, which reads it as nonclinical", () => {
    expect(declaredMatchesLabel("Study reports", "nonclinical_study_report")).toBe(true);
    expect(declaredMatchesLabel("Study reports", "clinical_study_protocol")).toBe(false);
  });

  it("does not let a bare 'reports', a clinical report or an unrelated label take the nonclinical rule", () => {
    expect(declaredMatchesLabel("Reports", "nonclinical_study_report")).toBe(false);
    expect(declaredMatchesLabel("Clinical pharmacology study reports", "nonclinical_study_report")).toBe(false);
    expect(declaredMatchesLabel("Toxicology", "nonclinical_study_report")).toBe(false);
    expect(declaredMatchesLabel("Pivotal GLP repeat-dose toxicology study reports", "clinical_study_protocol")).toBe(false);
    expect(declaredMatchesLabel("Pivotal GLP repeat-dose toxicology study reports", "nonclinical_overview")).toBe(false);
    expect(resolve("Pivotal GLP repeat-dose toxicology study reports").sources).toEqual(["XY-1234-tox-28d"]);
  });

  it("matches a nonclinical memo and memorandum, in either spelling", () => {
    for (const declared of ["Nonclinical memo", "Non-clinical memo", "Non-clinical memorandum"]) {
      expect(declaredMatchesLabel(declared, "nonclinical_memo"), declared).toBe(true);
    }
    expect(declaredMatchesLabel("Non-clinical memorandum", "nonclinical_study_report")).toBe(false);
    expect(resolve("Non-clinical memorandum")).toEqual({ sources: ["XY-1234-mec-memo"], note: "" });
  });

  it("matches whole words only, so clinical never matches nonclinical", () => {
    expect(declaredMatchesLabel("clinical study report", "nonclinical_study_report")).toBe(false);
    expect(declaredMatchesLabel("clinical", "nonclinical_overview")).toBe(false);
    expect(declaredMatchesLabel("clinical", "clinical_study_protocol")).toBe(false);
    expect(resolve("clinical study report").sources).toEqual(ALL);
  });

  it("matches a one-word label only by equality or alias, never by one word of a long phrase", () => {
    expect(declaredMatchesLabel("Protocol", "Protocol")).toBe(true);
    expect(declaredMatchesLabel("Protocol deviations log", "Protocol")).toBe(false);
    expect(declaredMatchesLabel("XY-1234 CMC section", "CMC")).toBe(false);
    expect(declaredMatchesLabel("protocol", "protocol_recruitment_and_retention_plan")).toBe(false);
  });

  it("reads case, plurals, punctuation, underscores and hyphens alike on both sides", () => {
    expect(normaliseSourceTerm("  Nonclinical-Study_Reports.  ")).toBe("nonclinical study report");
    expect(normaliseSourceTerm("Sponsor's (ASRP) data;")).toBe("sponsor asrp data");
    expect(normaliseSourceTerm("process")).toBe("process");
    expect(normaliseSourceTerm("XY-1234 2019 sponsor\u2019s reports")).toBe("xy 1234 2019 sponsor report");
    expect(declaredMatchesLabel("NONCLINICAL STUDY REPORTS", "nonclinical_study_report")).toBe(true);
    expect(declaredMatchesLabel("nonclinical memos", "nonclinical_memo")).toBe(true);
    expect(declaredMatchesLabel("Protocol synopses?", "clinical_study_protocol")).toBe(true);
    expect(declaredMatchesLabel("Protocol, synopsis!", "clinical_study_protocol")).toBe(true);
  });

  it("narrows to the sources that match when some declared values do, and names the rest", () => {
    const got = resolve("Nonclinical study reports", "Protocol synopsis", "Stability data");
    expect(got.sources).toEqual(["XY-1234-tox-28d", "XY-1234-protocol"]);
    expect(got.note).toContain("Stability data");
    expect(got.note).not.toContain("Protocol synopsis");
  });

  it("falls back to every source when nothing declared matches, naming what was declared", () => {
    expect(resolve("Stability data", "Batch records")).toEqual({
      sources: ALL,
      note: `Declared sources "Stability data", "Batch records" matched none of this document's sources, so it draws on all of them.`,
    });
  });

  it("still matches a literal doc_id, exactly", () => {
    expect(resolve("XY-1234-mec-memo")).toEqual({ sources: ["XY-1234-mec-memo"], note: "" });
    expect(resolve("xy-1234-mec-memo").sources).toEqual(ALL);
  });

  it("keeps the fallback note within the contract's limit", () => {
    const many = Array.from({ length: 300 }, (_, index) => `missing-label-${index}`);
    const { sources, note } = resolveDeclaredSources(many, library);
    expect(sources).toEqual(ALL);
    expect(note.length).toBeLessThanOrEqual(2_000);
    expect(note).toContain("… matched none of this document's sources, so it draws on all of them.");
  });
});

describe("a section that declares no sources", () => {
  it("gets every source of the document by default", async () => {
    const { sections } = await build(input());
    expect(sections[1].sources).toEqual(["XY-1234-protocol", "XY-1234-cmc"]);
    expect(sections[1].note).toBe("");
  });

  it("gets no source when the option says none, while a declaring section keeps its own", async () => {
    const { sections } = await build(input({ sectionsWithoutSources: "none" }));
    expect(sections[1].sources).toEqual([]);
    expect(sections[0].sources).toEqual(["XY-1234-protocol"]);
  });
});

describe("the document type", () => {
  const typeOf = (documentType: string, given?: string) => documentTypeFor({ document_type: documentType }, given);

  it("is the skill's own type as a slug, so a type the skill defines de novo is carried through", () => {
    expect(typeOf("CPP")).toBe("cpp");
    expect(typeOf("Docgen Web Erd")).toBe("docgen_web_erd");
    expect(typeOf("  Stability -- Report (v2) ")).toBe("stability_report_v2");
  });

  it("maps a known name for a type with its own agent onto that type", () => {
    expect(typeOf("Nonclinical Overview")).toBe("nco");
    expect(typeOf("QCS EZ")).toBe("qcs_ez");
    expect(typeOf("QCS")).toBe("qcs_ez");
    expect(typeOf("Quality Control Summary")).toBe("qcs_ez");
    expect(typeOf("Clinical Study Protocol")).toBe("protocol");
    expect(typeOf("Quality Overall Summary")).toBe("qos");
    expect(typeOf("Statistical Analysis Plan")).toBe("sap");
    expect(typeOf("Study Monitoring Plan")).toBe("smp");
  });

  it("reads a looser name for a type with its own agent: hyphens, a CTD module prefix, a trailing qualifier", () => {
    for (const title of [
      "Module 2.4.3 Nonclinical Overview Pharmacokinetics",
      "Module 2.4.3 Nonclinical Overview – Pharmacokinetics",
      "Non-clinical Overview",
      "non clinical overview",
      "CTD Module 2.4 Nonclinical Overview",
      "CTD Module 2.4",
      "Module 2.4.3",
      "2.4",
      "NCO",
      "NCO - Pharmacokinetics",
      "Nonclinical Overview Pharmacokinetics",
    ]) {
      expect(typeOf(title), title).toBe("nco");
    }
    for (const title of ["Quality Control Summary", "Quality Control Summary (EZ)", "Quality Control Specification (QCS) Report", "QCS", "QCS EZ", "qcs-ez v2"]) {
      expect(typeOf(title), title).toBe("qcs_ez");
    }
    for (const title of ["Quality Overall Summary", "QOS", "Module 2.3", "CTD Module 2.3 Quality Overall Summary"]) {
      expect(typeOf(title), title).toBe("qos");
    }
  });

  it("leaves a name that only resembles a known one as its own type", () => {
    expect(typeOf("Overview of Nonclinical Studies")).toBe("overview_of_nonclinical_studies");
    expect(typeOf("Module 2.5 Clinical Overview")).toBe("module_2_5_clinical_overview");
    expect(typeOf("Module 2.5")).toBe("module_2_5");
    expect(typeOf("Module 3")).toBe("module_3");
    expect(agentAppFor(typeOf("Module 2.5 Clinical Overview"))).toBe("skill");
  });

  it("is read from the skill's title when the skill names no type, by the same rules", () => {
    const derived = (name: string, given?: string) => documentTypeFor({ document_type: "", name, id: "skill-1" }, given);
    expect(derived("Module 2.4.3 Nonclinical Overview Pharmacokinetics")).toBe("nco");
    expect(derived("Non-clinical Overview")).toBe("nco");
    expect(derived("CTD Module 2.4 Nonclinical Overview")).toBe("nco");
    expect(derived("NCO")).toBe("nco");
    expect(derived("Quality Control Summary")).toBe("qcs_ez");
    // The caller's type still comes before the title.
    expect(derived("NCO", "qos")).toBe("qos");
  });

  it("is the title's own slug for an unregistered title, and the id's for a title with no letters or digits", () => {
    expect(documentTypeFor({ document_type: "", name: "Stability Report v2", id: "skill-1" })).toBe("stability_report_v2");
    expect(documentTypeFor({ document_type: "  ", name: "!!", id: "Skill-7" })).toBe("skill_7");
    expect(agentAppFor("stability_report_v2")).toBe("skill");
  });

  it("is refused when neither the skill nor the caller names one, including a name with no letters or digits", () => {
    for (const blank of ["", "   ", "  -- ", "!!!"]) {
      expect(() => typeOf(blank)).toThrow(expect.objectContaining({ status: 422, code: "document_type_required" }));
      expect(() => typeOf(blank, "  -- ")).toThrow(expect.objectContaining({ code: "document_type_required" }));
    }
  });

  it("is capped at 64 characters and still a valid slug when a long name is cut on a separator", () => {
    const long = `${"a".repeat(63)} ${"b".repeat(16)}`;
    expect(long).toHaveLength(80);
    const slug = documentTypeSlug(long);
    expect(slug).toBe("a".repeat(63));
    expect(slug).toMatch(DOCUMENT_TYPE_PATTERN);
    expect(documentTypeSlug("x".repeat(80))).toBe("x".repeat(64));
  });

  it("is the caller's when the skill names none, normalised the same way", () => {
    expect(typeOf("", "Nonclinical Overview")).toBe("nco");
    expect(typeOf("  ", "Docgen Web Erd")).toBe("docgen_web_erd");
  });

  it("is the skill's when the skill and the caller disagree, and the disagreement is not refused", async () => {
    expect(typeOf("CPP", "qcs_ez")).toBe("cpp");
    const plan = await buildGenerationRequest(
      input({ skill: skill({ document_type: "Nonclinical Overview" }), documentType: "qos" }),
    );
    expect(plan).toMatchObject({ request: { documentType: "nco" }, appName: "nco" });
  });

  it("is sent as the skill's type and runs on that type's agent when it has one", async () => {
    const plan = await buildGenerationRequest(input());
    expect(plan.request.documentType).toBe("qcs_ez");
    expect(plan.appName).toBe("qcs_ez");
  });

  it("is sent under its own name and gets its own agent, built from its skill by the skill app, when it has no agent of its own", async () => {
    const plan = await buildGenerationRequest(input({ skill: skill({ document_type: "Docgen Web Erd" }) }));
    expect(plan.request.documentType).toBe("docgen_web_erd");
    expect(plan.appName).toBe("skill");
  });

  it("is read from the skill's title by the request when the skill names none, and runs on that type's agent", async () => {
    const plan = await buildGenerationRequest(input({ skill: skill({ document_type: "", name: "Module 2.4.3 Nonclinical Overview Pharmacokinetics" }) }));
    expect(plan).toMatchObject({ request: { documentType: "nco" }, appName: "nco" });
  });

  it("runs on the skill app under the title's slug when the title is no registered type", async () => {
    const plan = await buildGenerationRequest(input({ skill: skill({ document_type: "", name: "XY-1234 Stability Report" }) }));
    expect(plan).toMatchObject({ request: { documentType: "xy_1234_stability_report" }, appName: "skill" });
  });

  it("is refused by the request only when the skill has no type, none was given and its title and id yield none", async () => {
    const error = await refusal(build(input({ skill: skill({ document_type: "", name: "--", id: "__" }) })));
    expect(error).toMatchObject({ status: 422, code: "document_type_required" });
  });
});

describe("the routing to the agents' apps", () => {
  it("names the seven apps and the six types with an agent of their own", () => {
    expect([...AGENT_APPS]).toEqual(["nco", "qcs_ez", "protocol", "qos", "sap", "smp", "skill"]);
    expect([...SPECIFIC_DOCUMENT_TYPES]).toEqual(["nco", "qcs_ez", "protocol", "qos", "sap", "smp"]);
  });

  it("sends each type with its own agent to that agent, and gives every other type its own agent on the skill app", () => {
    for (const type of SPECIFIC_DOCUMENT_TYPES) expect(agentAppFor(type)).toBe(type);
    for (const type of ["cpp", "docgen_web_erd", "skill", "nco_v2", "quality_overall_summary"]) {
      expect(agentAppFor(type)).toBe("skill");
    }
  });
});

describe("the document's sources", () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `XY-1234-src-${index}`);
  const anything = async (docId: string): Promise<CatalogSource> => ({ doc_id: docId, labels: [] });

  it("are deduplicated and each looked up once", async () => {
    catalog.mockClear();
    const request = await build(input({ sourceDocIds: ["XY-1234-cmc", "XY-1234-cmc"] }));
    expect(request.sourceIds).toEqual(["XY-1234-cmc"]);
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  it("refuse a source the catalog does not hold, naming it", async () => {
    const error = await refusal(build(input({ sourceDocIds: ["XY-1234-protocol", "XY-9999-gone"] })));
    expect(error).toMatchObject({ status: 422, code: "unknown_source", details: { docIds: ["XY-9999-gone"] } });
  });

  it("refuse a source that is not a document id", async () => {
    const error = await refusal(build(input({ sourceDocIds: ["../etc/passwd"] })));
    expect(error).toMatchObject({ status: 422, code: "invalid_source" });
  });

  it("are capped at 50, and 51 are refused with the cap named before any lookup", async () => {
    expect(MAX_DOCUMENT_SOURCES).toBe(50);
    const lookup = vi.fn(anything);
    await expect(checkedSources(ids(50), lookup)).resolves.toHaveLength(50);
    lookup.mockClear();
    const error = await refusal(checkedSources(ids(51), lookup));
    expect(error).toMatchObject({ status: 422, code: "too_many_sources", details: { max: 50 } });
    expect(error.message).toContain("50");
    expect(lookup).not.toHaveBeenCalled();
  });

  it("are looked up in parallel, never more at once than the limit, and kept in the order chosen", async () => {
    let inFlight = 0;
    let peak = 0;
    const lookup = async (docId: string): Promise<CatalogSource> => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight--;
      return { doc_id: docId, labels: [] };
    };
    const got = await checkedSources(ids(30), lookup);
    expect(peak).toBe(CATALOG_LOOKUP_CONCURRENCY);
    expect(got.map((source) => source.doc_id)).toEqual(ids(30));
  });
});

describe("the principal sent to the agents", () => {
  it("is an opaque id that is stable for one person and fits the contract's id rules", () => {
    const id = agentPrincipalId(SECRET, "sarah.chen@example.com");
    expect(id).toMatch(/^u_[0-9a-f]{32}$/);
    expect(ContractId.safeParse(id).success).toBe(true);
    expect(agentPrincipalId(SECRET, "  Sarah.Chen@Example.com ")).toBe(id);
  });

  it("differs between people and between secrets", () => {
    const sarah = agentPrincipalId(SECRET, "sarah.chen@example.com");
    expect(agentPrincipalId(SECRET, "maya.patel@example.com")).not.toBe(sarah);
    expect(agentPrincipalId(`${SECRET}-other`, "sarah.chen@example.com")).not.toBe(sarah);
  });

  it("never carries the e-mail, in the principal or anywhere in the request", async () => {
    const request = await build(input());
    expect(request.principal.userId).not.toContain("sarah");
    expect(JSON.stringify(request)).not.toContain("sarah.chen");
  });

  it("is refused with a typed 503 when the web has no secret, rather than falling back to the e-mail", async () => {
    expect(() => agentPrincipalId("", "sarah.chen@example.com")).toThrow(
      expect.objectContaining({ status: 503, code: "principal_key_missing" }),
    );
    const error = await refusal(build(input({ principalSecret: "" })));
    expect(error).toMatchObject({ status: 503, code: "principal_key_missing" });
  });
});

describe("planRuns", () => {
  const outline = (count: number, conditions: Record<number, number> = {}) =>
    Array.from({ length: count }, (_, index) => ({
      id: `s${index}`,
      ...(index in conditions ? { appliesWhen: { field: `s${conditions[index]}` } } : {}),
    }));
  const sizes = (runs: unknown[][]) => runs.map((run) => run.length);

  it("keeps a short document in one run", () => {
    expect(sizes(planRuns(outline(MAX_SECTIONS_PER_RUN)))).toEqual([MAX_SECTIONS_PER_RUN]);
    expect(planRuns([])).toEqual([]);
  });

  it("splits a long document into consecutive runs of at most the limit, in order", () => {
    const sections = outline(10);
    const runs = planRuns(sections, 4);
    expect(sizes(runs)).toEqual([4, 4, 2]);
    expect(runs.flat()).toEqual(sections);
  });

  it("keeps a condition and the field that governs it in the same run", () => {
    // s5 depends on s2: no run may end between them.
    const runs = planRuns(outline(10, { 5: 2 }), 4);
    expect(sizes(runs)).toEqual([2, 4, 4]);
    const runOf = (id: string) => runs.findIndex((run) => run.some((s) => s.id === id));
    expect(runOf("s5")).toBe(runOf("s2"));
  });

  it("gives every run an outline the contract accepts on its own", () => {
    const runs = planRuns(outline(12, { 3: 1, 7: 6, 11: 8 }), 4);
    for (const run of runs) {
      const seen = new Set<string>();
      for (const s of run) {
        if (s.appliesWhen) expect(seen.has(s.appliesWhen.field)).toBe(true);
        seen.add(s.id);
      }
    }
  });

  it("refuses a condition that points forward or names no section", () => {
    const forward = [{ id: "a", appliesWhen: { field: "b" } }, { id: "b" }];
    expect(() => planRuns(forward, 4)).toThrow(expect.objectContaining({ code: "condition_out_of_order" }));
    expect(() => planRuns([{ id: "a", appliesWhen: { field: "zz" } }], 4)).toThrow(
      expect.objectContaining({ code: "condition_out_of_order" }),
    );
  });

  it("refuses sections bound by conditions that cannot fit in one run", () => {
    expect(() => planRuns(outline(6, { 5: 0 }), 4)).toThrow(
      expect.objectContaining({ code: "conditions_span_too_long" }),
    );
  });

  it("defaults to 16 sections a run, 4 waves of 4 at two 30 s steps each within the client's 280 s", () => {
    expect(MAX_SECTIONS_PER_RUN).toBe(16);
    expect(Math.ceil(MAX_SECTIONS_PER_RUN / 4) * 2 * 30_000).toBeLessThanOrEqual(280_000);
  });
});

describe("requestedSections", () => {
  const outline = (count: number, conditions: Record<number, number> = {}) =>
    Array.from({ length: count }, (_, index) => ({
      id: `s${index}`,
      ...(index in conditions ? { appliesWhen: { field: `s${conditions[index]}` } } : {}),
    }));
  const ids = (sections: { id: string }[]) => sections.map((s) => s.id);

  it("keeps only the requested ids, in the skill's own order regardless of the order asked for", () => {
    const kept = requestedSections(outline(5), new Set(["s3", "s1"]));
    expect(ids(kept)).toEqual(["s1", "s3"]);
  });

  it("drops an id the skill does not have", () => {
    expect(ids(requestedSections(outline(3), new Set(["s1", "s99"])))).toEqual(["s1"]);
  });

  it("adds a requested section's governing field even when it was not itself requested", () => {
    // s3 only applies when s1 holds a value: requesting s3 alone must still carry s1.
    const kept = requestedSections(outline(5, { 3: 1 }), new Set(["s3"]));
    expect(ids(kept)).toEqual(["s1", "s3"]);
  });

  it("follows a chain of conditions back to its root", () => {
    // s4 depends on s2, which itself depends on s0; requesting s4 alone must carry both.
    const kept = requestedSections(outline(5, { 2: 0, 4: 2 }), new Set(["s4"]));
    expect(ids(kept)).toEqual(["s0", "s2", "s4"]);
  });

  it("never duplicates a field that was already requested", () => {
    const kept = requestedSections(outline(5, { 3: 1 }), new Set(["s1", "s3"]));
    expect(ids(kept)).toEqual(["s1", "s3"]);
  });
});

describe("buildGenerationRequest with a requested subset", () => {
  const sections = [
    section("Background", "protocol"),
    section("Dosing", "protocol"),
    section("Safety", "protocol"),
    section("Efficacy", "protocol"),
    section("Stability", "protocol"),
  ];

  it("sends only the requested section of a five-section skill", async () => {
    const { sections: sent } = await build(input({ skill: skill({ sections }), sectionIds: ["safety"] }));
    expect(sent.map((s) => s.id)).toEqual(["safety"]);
  });

  it("sends the requested sections in skill order, not the order asked for", async () => {
    const { sections: sent } = await build(
      input({ skill: skill({ sections }), sectionIds: ["stability", "background"] }),
    );
    expect(sent.map((s) => s.id)).toEqual(["background", "stability"]);
  });

  it("builds the whole skill when no sectionIds are given, as before", async () => {
    const { sections: sent } = await build(input({ skill: skill({ sections }) }));
    expect(sent.map((s) => s.id)).toEqual(["background", "dosing", "safety", "efficacy", "stability"]);
  });
});

describe("catalogLookup", () => {
  const deps = (documents: unknown[]) => ({ searchV2: { call: async () => ({ documents }) } }) as unknown as Deps;
  const native = { ...synthetic.documentsReply().documents[0], doc_id: "XY-1234-protocol", document_type: "Protocol" };
  it("projects the native document type", async () => {
    await expect(catalogLookup(deps([native]), user())("XY-1234-protocol")).resolves.toEqual({
      doc_id: "XY-1234-protocol",
      labels: ["Protocol"],
    });
  });
  it("refuses unknown and parked sources", async () => {
    await expect(catalogLookup(deps([]), user())("missing")).resolves.toBeNull();
    await expect(
      catalogLookup(deps([{ ...native, status: "parked" }]), user())("XY-1234-protocol"),
    ).resolves.toBeNull();
  });
  it("requires an active reader before the catalog call", async () => {
    const principal = { ...user(), status: "inactive" };
    await expect(catalogLookup(deps([native]), principal as never)("XY-1234-protocol")).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe("the sources' labels", () => {
  it("are sent for each source that has any, trimmed", async () => {
    const plan = await buildGenerationRequest(input({ sourceDocIds: ["XY-1234-protocol", "XY-1234-ib"] }));
    expect(plan.request.sourceLabels).toEqual({ "XY-1234-protocol": ["Protocol"], "XY-1234-ib": ["IB"] });
  });

  it("leave out a source with none and cap the rest", () => {
    const many = Array.from({ length: 25 }, (_, i) => `label ${i}`);
    const labels = sourceLabels([
      { doc_id: "a", labels: [" ", ""] },
      { doc_id: "b", labels: many },
    ]);
    expect(labels).toEqual({ b: many.slice(0, 20) });
  });
});

describe("a section's structured metadata", () => {
  const mapped = (metadata: Record<string, unknown> | null, extra: Record<string, unknown> = {}) =>
    skill({
      sections: [
        { name: "Background", content: "**Expectation:** Summarise XY-1234.\n**Sources:** Protocol", metadata },
      ],
      ...extra,
    });

  it("carries each source_mapping source as sourceMapping and the review trigger as reviewTrigger", async () => {
    const metadata = {
      section_key: "background",
      source_mapping: [{ source: "protocol synopsis", verbatim: false }, { source: " " }, { render_as: "no source" }],
      human_review_trigger: "the study is blinded",
    };
    const plan = await buildGenerationRequest(input({ skill: mapped(metadata) }));
    expect(plan.request.sections[0]).toMatchObject({
      sourceMapping: ["protocol synopsis"],
      reviewTrigger: "the study is blinded",
      sources: ["XY-1234-protocol"],
    });
  });

  it("adds nothing for a section without metadata, or a trigger stated as none", async () => {
    const none = await buildGenerationRequest(
      input({ skill: mapped({ human_review_trigger: "none - always populated" }) }),
    );
    const bare = await buildGenerationRequest(input());
    for (const section of [...none.request.sections, ...bare.request.sections]) {
      expect(section).not.toHaveProperty("sourceMapping");
      expect(section).not.toHaveProperty("reviewTrigger");
    }
  });

  it("sends the skill's model and guardrails, and no model when the skill names none", async () => {
    const plan = await buildGenerationRequest(
      input({ skill: mapped(null, { model: " gemini-2.5-pro ", guardrails: "Never invent protocol facts." }) }),
    );
    expect(plan.request).toMatchObject({ model: "gemini-2.5-pro", guardrails: "Never invent protocol facts." });
    expect((await buildGenerationRequest(input())).request).not.toHaveProperty("model");
  });
});

it.each(["doc/a", "with space", "a".repeat(161)])("rejects malformed source %s before catalog lookup", async (id) => {
  const catalog = vi.fn();
  await expect(checkedSources([id], catalog)).rejects.toMatchObject({ status: 422 });
  expect(catalog).not.toHaveBeenCalled();
});
