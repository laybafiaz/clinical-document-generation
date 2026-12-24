// A realistic POST /plan answer (services/docgen-agents/shared/plan.py), synthetic throughout: the invented
// product XY-1234 and the `cpp` type, which has no agent of its own and is built from its skill on the `skill`
// app. One section of each kind the skill app writes here, plus one evidence section owned by a sub-skill and
// written only when the author's route input is oral or nasogastric.

export const SOURCE = "XY-1234-cmc";
export const TABLES = "xy1234-tablets-composition";

export function cppPlan(correlationId = "corr-plan-0001", overrides: Record<string, unknown> = {}) {
  return {
    contract: "docgen.plan",
    version: "1",
    correlationId,
    document: {
      documentType: "cpp",
      documentId: "doc-XY-1234-001",
      app: "skill",
      agent: "cpp_document",
      description: "Writes 'cpp' documents from skill skill-xy-1234-cpp 1.0, section by section.",
      skillId: "skill-xy-1234-cpp",
      skillRev: "1.0",
    },
    subAgents: [
      { name: "evidence_writer", role: "Composes a section from searched evidence.", usesModel: false, tools: ["search"], optional: false },
      { name: "table_reader", role: "Reads named cells from source tables.", usesModel: false, tools: ["table"], optional: false },
      { name: "field_filler", role: "Places inputs and fixed values exactly.", usesModel: false, tools: [], optional: false },
      { name: "quality_checker", role: "Checks every unit against the rules.", usesModel: false, tools: [], optional: true },
    ],
    sections: [
      {
        id: "route",
        heading: "Route of administration",
        kind: "input",
        subAgent: "field_filler",
        checkedBy: "quality_checker",
        skillId: "skill-xy-1234-cpp",
        skillRev: "1.0",
        subSkill: false,
        sources: [],
        tools: [],
        condition: null,
        needs: [{ key: "route", reason: "input" }],
      },
      {
        id: "active",
        heading: "Active ingredient",
        kind: "extract",
        subAgent: "table_reader",
        checkedBy: "quality_checker",
        skillId: "skill-xy-1234-cpp",
        skillRev: "1.0",
        subSkill: false,
        sources: [TABLES],
        tools: ["table"],
        condition: null,
        needs: [{ key: "strength", reason: "column" }],
      },
      {
        id: "background",
        heading: "1. Background",
        kind: "evidence",
        subAgent: "evidence_writer",
        checkedBy: "quality_checker",
        skillId: "skill-xy-1234-cpp",
        skillRev: "1.0",
        subSkill: false,
        sources: [SOURCE],
        tools: ["search"],
        condition: null,
        needs: [],
      },
      {
        id: "oral",
        heading: "Oral exposure",
        kind: "evidence",
        subAgent: "evidence_writer",
        checkedBy: "quality_checker",
        skillId: "skill-xy-1234-pk",
        skillRev: "3.0",
        subSkill: true,
        sources: [SOURCE, TABLES],
        tools: ["search"],
        condition: { field: "route", values: ["oral", "nasogastric"], decidedBy: "author", inputKey: "route" },
        needs: [{ key: "route", reason: "condition" }],
      },
    ],
    needs: [
      {
        key: "route",
        supplied: true,
        for: [
          { reason: "input", sections: ["route"] },
          { reason: "condition", sections: ["oral"], values: ["oral", "nasogastric"] },
        ],
      },
      { key: "strength", supplied: false, for: [{ reason: "column", sections: ["active"] }] },
    ],
    counts: { sections: 4, subAgents: 4, needs: 2, unsupplied: 1 },
    ...overrides,
  };
}
