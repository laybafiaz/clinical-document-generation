import type { Plan, PlanCondition, PlanNeed, PlanSection, PlanSubAgent } from "@/shared/api/plan";

// "How this document is built", as data: the agents' plan (POST /plan) grouped for the view. Pure, so the view
// and its tests read the same thing. Nothing here invents a fact the plan does not state.

// The legend, word for word. One line per term the team and the client asked about.
export const LEGEND: ReadonlyArray<{ term: string; definition: string }> = [
  { term: "Orchestration skill", definition: "the published skill that defines this document type." },
  { term: "Sub-skill", definition: "a skill that owns one section; the orchestration skill routes that section to it." },
  {
    term: "Document agent (orchestrator)",
    definition: "built from the skill; runs the sections in order and sends each to a sub-agent.",
  },
  { term: "Sub-agent", definition: "a reusable writer or checker." },
  { term: "Tool", definition: "what a sub-agent reads from — search over your sources, or tables." },
  { term: "Run", definition: "one generation of this document." },
];

const TOOL_LABELS: Record<string, string> = { search: "search", table: "table" };
export const toolLabel = (tool: string): string => TOOL_LABELS[tool] ?? tool;

const DECIDERS: Record<PlanCondition["decidedBy"], string> = {
  author: "the author",
  skill: "the skill",
  generation: "generation",
};

export interface SectionView {
  id: string;
  heading: string;
  kind: PlanSection["kind"];
  // Position in the outline, from 1.
  position: number;
  writer: string;
  checker: string | null;
  // "skill-sub-pk@3.0" when a sub-skill owns the section, else null.
  subSkill: string | null;
  sourceCount: number;
  tools: string[];
  condition: string | null;
  // The input keys this section needs from the author, once each.
  needsKeys: string[];
  // Of those, the ones the request does not supply yet.
  missingKeys: string[];
}

export interface SubAgentView {
  name: string;
  role: string;
  usesModel: boolean;
  optional: boolean;
  tools: string[];
  // The sections this sub-agent writes, in outline order.
  writes: SectionView[];
  // How many sections it checks (as the document agent's checker).
  checks: number;
}

export interface NeedView {
  key: string;
  supplied: boolean;
  // One line per purpose: what the value is for, naming sections by heading.
  purposes: string[];
}

export interface OrchestrationView {
  skill: { id: string; rev: string; label: string };
  agent: { name: string; role: "orchestrator"; description: string; app: string; documentType: string };
  subAgents: SubAgentView[];
  sections: SectionView[];
  needs: NeedView[];
  counts: { sections: number; subAgents: number; needs: number; unsupplied: number; subSkills: number };
}

const headingOf = (byId: Map<string, PlanSection>, id: string): string => {
  const heading = byId.get(id)?.heading.trim();
  return heading ? heading : id;
};

const listOf = (values: string[]): string => {
  const quoted = values.map((value) => `"${value}"`);
  if (quoted.length <= 1) return quoted.join("");
  return `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
};

// "Only when "Route" is "oral" or "nasogastric"; decided by the author".
export function conditionLine(condition: PlanCondition | null, byId: Map<string, PlanSection>): string | null {
  if (!condition) return null;
  const field = headingOf(byId, condition.field);
  return `Only when "${field}" is ${listOf(condition.values)}; decided by ${DECIDERS[condition.decidedBy]}`;
}

const sectionList = (ids: string[], byId: Map<string, PlanSection>): string =>
  ids.map((id) => `"${headingOf(byId, id)}"`).join(", ");

// What one need is for, in words.
export function purposeLine(purpose: PlanNeed["for"][number], byId: Map<string, PlanSection>): string {
  const sections = sectionList(purpose.sections, byId);
  switch (purpose.reason) {
    case "input":
      return `The value of ${sections}`;
    case "column":
      return `The table column read for ${sections}`;
    case "condition": {
      const when = purpose.values?.length ? ` (written only when it is ${listOf(purpose.values)})` : "";
      return `Decides whether ${sections} is written${when}`;
    }
  }
}

const unique = (values: string[]): string[] => [...new Set(values)];

export function orchestrationView(plan: Plan): OrchestrationView {
  const byId = new Map(plan.sections.map((section) => [section.id, section]));
  const supplied = new Map(plan.needs.map((need) => [need.key, need.supplied]));

  const sections: SectionView[] = plan.sections.map((section, index) => {
    const needsKeys = unique(section.needs.map((need) => need.key));
    return {
      id: section.id,
      heading: section.heading.trim() || section.id,
      kind: section.kind,
      position: index + 1,
      writer: section.subAgent,
      checker: section.checkedBy,
      subSkill: section.subSkill ? `${section.skillId}@${section.skillRev}` : null,
      sourceCount: section.sources.length,
      tools: section.tools,
      condition: conditionLine(section.condition, byId),
      needsKeys,
      // A key the plan's needs list does not name is reported missing rather than assumed given.
      missingKeys: needsKeys.filter((key) => supplied.get(key) !== true),
    };
  });

  const subAgents: SubAgentView[] = plan.subAgents.map((sub: PlanSubAgent) => ({
    name: sub.name,
    role: sub.role,
    usesModel: sub.usesModel,
    optional: sub.optional,
    tools: sub.tools,
    writes: sections.filter((section) => section.writer === sub.name),
    checks: sections.filter((section) => section.checker === sub.name).length,
  }));

  const needs: NeedView[] = plan.needs.map((need) => ({
    key: need.key,
    supplied: need.supplied,
    purposes: need.for.map((purpose) => purposeLine(purpose, byId)),
  }));
  // A key a section needs that the plan's needs list omits is shown there too, as missing, so the document's
  // summary never says "all supplied" while a section says a value is missing.
  const listed = new Set(plan.needs.map((need) => need.key));
  const omitted = new Map<string, Map<PlanNeed["for"][number]["reason"], string[]>>();
  for (const section of plan.sections) {
    for (const need of section.needs) {
      if (listed.has(need.key)) continue;
      const reasons = omitted.get(need.key) ?? new Map();
      const ids = reasons.get(need.reason) ?? [];
      if (!ids.includes(section.id)) ids.push(section.id);
      reasons.set(need.reason, ids);
      omitted.set(need.key, reasons);
    }
  }
  for (const [key, reasons] of omitted) {
    needs.push({
      key,
      supplied: false,
      purposes: [...reasons].map(([reason, ids]) => purposeLine({ reason, sections: ids }, byId)),
    });
  }

  const { document } = plan;
  return {
    skill: { id: document.skillId, rev: document.skillRev, label: `${document.skillId}@${document.skillRev}` },
    agent: {
      name: document.agent,
      role: "orchestrator",
      description: document.description,
      app: document.app,
      documentType: document.documentType,
    },
    subAgents,
    sections,
    needs,
    counts: {
      sections: sections.length,
      subAgents: subAgents.length,
      needs: needs.length,
      unsupplied: needs.filter((need) => !need.supplied).length,
      // Distinct sub-skills: one that owns three sections is one sub-skill.
      subSkills: new Set(sections.flatMap((section) => (section.subSkill ? [section.subSkill] : []))).size,
    },
  };
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
