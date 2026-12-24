// The template's guidance in a request (D5): each anchored section's instruction text is added to its expectation,
// within the contract's limit and never as a refusal; no contract change. Synthetic skills and templates only.
import { describe, expect, it } from "vitest";
import { LIMITS } from "@/server/agents/contract";
import { buildGenerationRequest, sectionPlans, TEMPLATE_GUIDANCE_LEAD, withTemplateGuidance, type CatalogSource } from "@/server/agents/request";
import { mapTemplate, templateParts } from "@/server/render/templateMap";
import { sectionGuidance } from "@/server/render/templateMapping";
import type { User } from "@/server/users/store";
import { SkillRecord } from "@/shared/api/skills";
import { CSR_BODY, templateDocx } from "../render/templateFixtures";

const skill = (sections: unknown[]) =>
  SkillRecord.parse({ id: "csr", name: "CSR Writer", status: "published", version: "1.0", document_type: "Clinical study report", description: "Writes the report.", sections });

const SECTIONS = [
  { name: "Introduction", content: "**Expectation:** Introduce study XY-0001.\n**Sources:** protocol" },
  { name: "Safety", content: "**Expectation:** List the adverse events.\n**Sources:** protocol" },
  { name: "Study phase", content: "", metadata: { kind: "input", input_key: "phase" } },
];
const SOURCES: CatalogSource[] = [{ doc_id: "XY-0001-protocol", labels: ["Protocol"] }];
const user: User = { email: "sarah.chen@example.com", name: "Sarah Chen", persona: "document-creator", role: "Document Author", initials: "SC", status: "active", sub: "" };

describe("the template's guidance in a section's expectation", () => {
  const bytes = templateDocx(CSR_BODY);
  const guidance = sectionGuidance(templateParts(bytes)!, mapTemplate(bytes)!, skill(SECTIONS), "t1");

  it("reads each heading's instruction paragraphs, by section id", () => {
    expect([...guidance]).toEqual([
      ["introduction", "Describe the background of the study and its rationale."],
      ["safety", "Guidance: list every adverse event by preferred term."],
    ]);
  });

  it("is added after the section's own expectation, for drafted sections only", () => {
    const plans = sectionPlans(skill(SECTIONS), SOURCES, undefined, undefined, undefined, guidance);
    expect(plans[0].expectation).toBe(`Introduce study XY-0001.\n\n${TEMPLATE_GUIDANCE_LEAD}\nDescribe the background of the study and its rationale.`);
    expect(plans[1].expectation).toContain("Guidance: list every adverse event by preferred term.");
    const input = plans.find((plan) => plan.kind === "input")!;
    expect(input.expectation ?? "").not.toContain(TEMPLATE_GUIDANCE_LEAD);
    // Without guidance the plans are exactly as before.
    expect(sectionPlans(skill(SECTIONS), SOURCES).map((plan) => plan.expectation)).toEqual(["Introduce study XY-0001.", "List the adverse events.", input.expectation]);
  });

  it("travels in the request built for a document", async () => {
    const { request } = await buildGenerationRequest({
      skill: skill(SECTIONS),
      documentId: "doc-XY-0001",
      sourceDocIds: ["XY-0001-protocol"],
      inputs: { phase: "2" },
      principal: user,
      correlationId: "corr-1",
      catalog: async (docId) => (docId === "XY-0001-protocol" ? SOURCES[0] : null),
      principalSecret: "synthetic-session-secret-0123456789abcdef",
      templateGuidance: guidance,
    });
    expect(request.sections[0].expectation).toContain(TEMPLATE_GUIDANCE_LEAD);
  });

  it("is cut to the room the contract leaves, and left out when there is none, so it never refuses a request", () => {
    const long = "x".repeat(LIMITS.expectation * 2);
    const cut = withTemplateGuidance("Introduce the study.", long);
    expect(cut.length).toBe(LIMITS.expectation);
    expect(cut.endsWith("…")).toBe(true);
    const full = "y".repeat(LIMITS.expectation - 10);
    expect(withTemplateGuidance(full, "Describe the background.")).toBe(full);
    expect(withTemplateGuidance("Own.", "  ")).toBe("Own.");
    expect(withTemplateGuidance("", "Guidance only.")).toBe(`${TEMPLATE_GUIDANCE_LEAD}\nGuidance only.`);
    const plans = sectionPlans(skill(SECTIONS), SOURCES, undefined, undefined, undefined, new Map([["introduction", long]]));
    expect(plans[0].expectation!.length).toBeLessThanOrEqual(LIMITS.expectation);
  });
});
