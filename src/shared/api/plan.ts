import { z } from "zod";

// The plan of a generation run: what the docgen-agents service answers to POST /plan
// (services/docgen-agents/shared/plan.py), and what GET /api/documents/:id/plan passes on to the browser.
// Strict about the fields the contract names, tolerant of fields it adds later (.loose keeps and ignores them).
// Shared, with no server import, so the "How this document is built" view reads the same type the server checks.

export const PLAN_CONTRACT = "docgen.plan";
export const PLAN_VERSION = "1";

// server/agents/contract.ts SECTION_KINDS (tests/agents/plan.test.ts holds the two equal).
export const PLAN_SECTION_KINDS = ["evidence", "input", "fixed", "extract"] as const;

const Name = z.string().min(1);

export const DECIDED_BY = ["author", "skill", "generation"] as const;
export const NEED_REASONS = ["input", "column", "condition"] as const;

export const PlanSubAgent = z
  .object({
    name: Name,
    role: z.string(),
    usesModel: z.boolean(),
    tools: z.array(Name),
    optional: z.boolean(),
  })
  .loose();
export type PlanSubAgent = z.output<typeof PlanSubAgent>;

export const PlanCondition = z
  .object({
    field: Name,
    values: z.array(z.string()).min(1),
    decidedBy: z.enum(DECIDED_BY),
    inputKey: Name.optional(),
  })
  .loose();
export type PlanCondition = z.output<typeof PlanCondition>;

export const PlanSectionNeed = z.object({ key: Name, reason: z.enum(NEED_REASONS) }).loose();

export const PlanSection = z
  .object({
    id: Name,
    heading: z.string(),
    kind: z.enum(PLAN_SECTION_KINDS),
    subAgent: Name,
    checkedBy: Name.nullable(),
    skillId: Name,
    skillRev: Name,
    subSkill: z.boolean(),
    sources: z.array(Name),
    tools: z.array(Name),
    condition: PlanCondition.nullable(),
    needs: z.array(PlanSectionNeed),
  })
  .loose();
export type PlanSection = z.output<typeof PlanSection>;

export const PlanPurpose = z
  .object({
    reason: z.enum(NEED_REASONS),
    sections: z.array(Name).min(1),
    values: z.array(z.string()).optional(),
  })
  .loose();
export type PlanPurpose = z.output<typeof PlanPurpose>;

export const PlanNeed = z.object({ key: Name, supplied: z.boolean(), for: z.array(PlanPurpose).min(1) }).loose();
export type PlanNeed = z.output<typeof PlanNeed>;

const Count = z.number().int().nonnegative();

export const Plan = z
  .object({
    contract: z.literal(PLAN_CONTRACT),
    version: z.literal(PLAN_VERSION),
    correlationId: Name,
    document: z
      .object({
        documentType: Name,
        documentId: Name,
        app: Name,
        agent: Name,
        description: z.string(),
        skillId: Name,
        skillRev: Name,
      })
      .loose(),
    subAgents: z.array(PlanSubAgent),
    sections: z.array(PlanSection),
    needs: z.array(PlanNeed),
    counts: z.object({ sections: Count, subAgents: Count, needs: Count, unsupplied: Count }).loose(),
  })
  .loose()
  .superRefine((plan, ctx) => {
    // Every sub-agent a section names is one the plan lists, so the view never draws a writer it cannot show.
    const names = new Set(plan.subAgents.map((sub) => sub.name));
    plan.sections.forEach((section, index) => {
      if (!names.has(section.subAgent)) {
        ctx.addIssue({ code: "custom", path: ["sections", index, "subAgent"], message: "names no listed sub-agent" });
      }
      if (section.checkedBy !== null && !names.has(section.checkedBy)) {
        ctx.addIssue({ code: "custom", path: ["sections", index, "checkedBy"], message: "names no listed sub-agent" });
      }
    });
  });
export type Plan = z.output<typeof Plan>;
